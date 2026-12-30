"""Isolated temporary demo workspace lifecycle and synthetic Ethiopian merchant seeder."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
import logging
import secrets
import uuid
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.security import hash_password
from app.models.credit import (
    CreditIdempotencyKey,
    CreditRecordStatus,
    CreditRepayment,
    CreditSale,
    Customer,
)
from app.models.daily_closing import ClosingStatus, DailyClosing
from app.models.transaction import (
    EntryKind,
    PaymentMethod,
    Transaction,
    TransactionStatus,
    TransactionType,
)
from app.models.transaction_idempotency import TransactionIdempotencyKey
from app.models.user import User
from app.services.closing_service import CURRENT_CREDIT_SNAPSHOT_VERSION
from app.services.ledger_service import (
    calculate_daily_summary,
    calculate_outstanding_credit,
    quantize_money,
)

DEMO_STORE_NAME = "Bole Coffee & Provisions"
DEMO_OWNER_NAME = "Demo Merchant"
ETHIOPIA_TZ = ZoneInfo("Africa/Addis_Ababa")
DEMO_HISTORY_DAYS = 30
DEMO_DISCREPANCY_OFFSET_DAYS = 4
DEMO_DISCREPANCY_AMOUNT = Decimal("-150.00")
_ZERO = Decimal("0.00")
_logger = logging.getLogger(__name__)


class DemoCapacityReachedError(Exception):
    """Raised when the maximum number of active demo workspaces is reached."""


class DemoWorkspaceNotFoundError(Exception):
    """Raised when attempting a demo operation on a missing or non-demo user."""


@dataclass(frozen=True, slots=True)
class DemoSeedStats:
    """Summary of synthetic rows inserted for a demo workspace."""

    reference_date: date
    days_seeded: int
    transactions_count: int
    closings_count: int
    customers_count: int
    credit_sales_count: int
    repayments_count: int


def get_ethiopia_today() -> date:
    """Return the current Gregorian business date in Africa/Addis_Ababa."""
    return datetime.now(ETHIOPIA_TZ).date()


def _delete_user_ledger_rows_fk_safe(db: Session, user_ids: list[int]) -> None:
    """Delete all child rows for the given positively-verified demo user IDs in FK-safe order."""
    if not user_ids:
        return

    db.execute(
        delete(CreditIdempotencyKey).where(CreditIdempotencyKey.user_id.in_(user_ids))
    )
    db.execute(
        delete(CreditRepayment).where(CreditRepayment.user_id.in_(user_ids))
    )
    db.execute(
        delete(CreditSale).where(CreditSale.user_id.in_(user_ids))
    )
    db.execute(
        delete(Customer).where(Customer.user_id.in_(user_ids))
    )
    db.execute(
        delete(TransactionIdempotencyKey).where(TransactionIdempotencyKey.user_id.in_(user_ids))
    )
    db.execute(
        delete(Transaction).where(Transaction.user_id.in_(user_ids))
    )
    db.execute(
        delete(DailyClosing).where(DailyClosing.user_id.in_(user_ids))
    )


def cleanup_expired_demo_workspaces(
    db: Session,
    *,
    batch_size: int = 10,
    now_utc: datetime | None = None,
) -> int:
    """
    Delete up to `batch_size` expired demo workspaces and their child rows atomically.

    Locks rows with SKIP LOCKED so concurrent cleanup runs never block or conflict.
    Strictly filters `users.is_demo IS TRUE` on both selection and final delete.
    """
    effective_now = now_utc or datetime.now(UTC)
    effective_batch = max(1, min(int(batch_size), 100))

    try:
        expired_ids = list(
            db.scalars(
                select(User.id)
                .where(
                    User.is_demo.is_(True),
                    User.demo_expires_at.is_not(None),
                    User.demo_expires_at <= effective_now,
                )
                .order_by(User.demo_expires_at.asc(), User.id.asc())
                .limit(effective_batch)
                .with_for_update(skip_locked=True)
            ).all()
        )
        if not expired_ids:
            return 0

        _delete_user_ledger_rows_fk_safe(db, expired_ids)
        result = db.execute(
            delete(User).where(
                User.id.in_(expired_ids),
                User.is_demo.is_(True),
            )
        )
        deleted_count = int(result.rowcount or 0)
        db.commit()
        return deleted_count
    except SQLAlchemyError:
        db.rollback()
        _logger.warning("Expired demo workspace cleanup failed and was rolled back.")
        raise


def purge_demo_workspace(db: Session, *, user_id: int) -> bool:
    """Delete a single demo workspace strictly verifying `is_demo IS TRUE`."""
    try:
        row_id = db.scalar(
            select(User.id)
            .where(User.id == user_id, User.is_demo.is_(True))
            .with_for_update()
        )
        if row_id is None:
            db.rollback()
            return False

        _delete_user_ledger_rows_fk_safe(db, [row_id])
        db.execute(
            delete(User).where(User.id == row_id, User.is_demo.is_(True))
        )
        db.commit()
        return True
    except SQLAlchemyError:
        db.rollback()
        raise


def _add_tx(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    tx_time: time,
    entry_kind: EntryKind,
    tx_type: TransactionType,
    amount: Decimal,
    description: str,
    category: str,
    payment_method: PaymentMethod | None,
) -> Transaction:
    tx = Transaction(
        user_id=user_id,
        business_date=business_date,
        transaction_time=tx_time,
        entry_kind=entry_kind.value,
        type=tx_type.value,
        amount=quantize_money(amount),
        description=description,
        category=category,
        payment_method=payment_method.value if payment_method else None,
        status=TransactionStatus.COMPLETED.value,
    )
    db.add(tx)
    return tx


def _add_credit_sale(
    db: Session,
    *,
    user_id: int,
    customer: Customer,
    business_date: date,
    tx_time: time,
    amount: Decimal,
    description: str,
    due_date: date | None,
    initial_payment: Decimal = _ZERO,
    initial_method: PaymentMethod | None = None,
) -> CreditSale:
    sale_tx = _add_tx(
        db,
        user_id=user_id,
        business_date=business_date,
        tx_time=tx_time,
        entry_kind=EntryKind.CREDIT_SALE,
        tx_type=TransactionType.INCOME,
        amount=amount,
        description=description,
        category="Sales",
        payment_method=None,
    )
    db.flush()

    sale = CreditSale(
        user_id=user_id,
        customer_id=customer.id,
        transaction_id=sale_tx.id,
        due_date=due_date,
        status=CreditRecordStatus.ACTIVE.value,
    )
    db.add(sale)
    db.flush()

    if initial_payment > _ZERO and initial_method is not None:
        init_tx = _add_tx(
            db,
            user_id=user_id,
            business_date=business_date,
            tx_time=tx_time,
            entry_kind=EntryKind.CREDIT_REPAYMENT,
            tx_type=TransactionType.COLLECTION,
            amount=initial_payment,
            description=f"Initial payment — {description}"[:255],
            category="Credit repayment",
            payment_method=initial_method,
        )
        db.flush()
        db.add(
            CreditRepayment(
                user_id=user_id,
                credit_sale_id=sale.id,
                transaction_id=init_tx.id,
                is_initial_payment=True,
                status=CreditRecordStatus.ACTIVE.value,
            )
        )
        db.flush()

    return sale


def _add_repayment(
    db: Session,
    *,
    user_id: int,
    sale: CreditSale,
    customer: Customer,
    business_date: date,
    tx_time: time,
    amount: Decimal,
    payment_method: PaymentMethod,
    description: str,
) -> CreditRepayment:
    rep_tx = _add_tx(
        db,
        user_id=user_id,
        business_date=business_date,
        tx_time=tx_time,
        entry_kind=EntryKind.CREDIT_REPAYMENT,
        tx_type=TransactionType.COLLECTION,
        amount=amount,
        description=description or f"Repayment from {customer.name}",
        category="Credit repayment",
        payment_method=payment_method,
    )
    db.flush()
    repayment = CreditRepayment(
        user_id=user_id,
        credit_sale_id=sale.id,
        transaction_id=rep_tx.id,
        is_initial_payment=False,
        status=CreditRecordStatus.ACTIVE.value,
    )
    db.add(repayment)
    db.flush()
    return repayment


def seed_demo_workspace_in_tx(
    db: Session,
    *,
    user_id: int,
    reference_date: date | None = None,
) -> DemoSeedStats:
    """
    Populate deterministic 30-day synthetic merchant data for `Bole Coffee & Provisions`
    inside the caller's active SQLAlchemy transaction (no internal commit).

    All closing snapshots are derived directly via `ledger_service` authoritative calculations.
    """
    today = reference_date or get_ethiopia_today()
    start_date = today - timedelta(days=DEMO_HISTORY_DAYS - 1)

    customers_spec = [
        ("Mekdes Alemu", "000-000-0101", "Regular office catering buyer (sample)"),
        ("Selamawit Bekele", "000-000-0102", "Neighborhood bakery wholesale (sample)"),
        ("Dawit Tadesse", "000-000-0103", "Monthly roasted beans order (sample)"),
        ("Yusuf Adem", "000-000-0104", "Cafe supplies account (sample)"),
        ("Hanna Girma", "000-000-0105", "Event refreshments order (sample)"),
    ]
    customers: dict[str, Customer] = {}
    for name, phone, notes in customers_spec:
        cust = Customer(user_id=user_id, name=name, phone=phone, notes=notes)
        db.add(cust)
        db.flush()
        customers[name] = cust

    tx_count = 0
    credit_sale_count = 0
    repayment_count = 0
    credit_sales_ref: dict[str, CreditSale] = {}

    def record_tx(**kwargs) -> Transaction:
        nonlocal tx_count
        tx_count += 1
        return _add_tx(db, user_id=user_id, **kwargs)

    def record_sale(key: str, **kwargs) -> CreditSale:
        nonlocal tx_count, credit_sale_count, repayment_count
        sale = _add_credit_sale(db, user_id=user_id, **kwargs)
        credit_sales_ref[key] = sale
        credit_sale_count += 1
        tx_count += 1
        if kwargs.get("initial_payment", _ZERO) > _ZERO:
            repayment_count += 1
            tx_count += 1
        return sale

    def record_rep(**kwargs) -> CreditRepayment:
        nonlocal tx_count, repayment_count
        rep = _add_repayment(db, user_id=user_id, **kwargs)
        repayment_count += 1
        tx_count += 1
        return rep

    opening_cash = Decimal("2500.00")
    closings_count = 0

    for offset in range(DEMO_HISTORY_DAYS):
        bdate = start_date + timedelta(days=offset)
        days_ago = (DEMO_HISTORY_DAYS - 1) - offset
        is_today = days_ago == 0

        # Deterministic weekly rhythm with gradual realistic revenue growth toward recent 7 days.
        trend_bonus = Decimal(offset * 75)
        weekday_bump = Decimal("650.00") if bdate.weekday() in (4, 5) else _ZERO
        seasonal_wave = Decimal(((offset * 37) % 5) * 180)

        morning_cash = Decimal("1850.00") + trend_bonus * Decimal("0.45") + seasonal_wave * Decimal("0.5") + weekday_bump * Decimal("0.5")
        afternoon_cash = Decimal("1450.00") + trend_bonus * Decimal("0.35") + seasonal_wave * Decimal("0.5") + weekday_bump * Decimal("0.5")
        mobile_sale = Decimal("1100.00") + trend_bonus * Decimal("0.40") + Decimal(((offset * 19) % 4) * 150)

        record_tx(
            business_date=bdate,
            tx_time=time(9, 15),
            entry_kind=EntryKind.OPERATING,
            tx_type=TransactionType.INCOME,
            amount=quantize_money(morning_cash),
            description="Morning coffee & pastry sales",
            category="Sales",
            payment_method=PaymentMethod.CASH,
        )
        record_tx(
            business_date=bdate,
            tx_time=time(14, 30),
            entry_kind=EntryKind.OPERATING,
            tx_type=TransactionType.INCOME,
            amount=quantize_money(afternoon_cash),
            description="Afternoon counter & provisions sales",
            category="Sales",
            payment_method=PaymentMethod.CASH,
        )
        record_tx(
            business_date=bdate,
            tx_time=time(16, 10),
            entry_kind=EntryKind.OPERATING,
            tx_type=TransactionType.INCOME,
            amount=quantize_money(mobile_sale),
            description="Packaged goods — mobile money sales",
            category="Sales",
            payment_method=PaymentMethod.MOBILE_MONEY,
        )

        if offset % 2 == 0 or is_today:
            card_sale = Decimal("650.00") + Decimal(((offset * 13) % 4) * 200)
            record_tx(
                business_date=bdate,
                tx_time=time(17, 5),
                entry_kind=EntryKind.OPERATING,
                tx_type=TransactionType.INCOME,
                amount=quantize_money(card_sale),
                description="Roasted coffee beans — card sales",
                category="Sales",
                payment_method=PaymentMethod.CARD,
            )

        daily_expense = Decimal("720.00") + Decimal(((offset * 23) % 5) * 110)
        expense_desc = (
            "Fresh milk & bakery restock"
            if offset % 3 == 0
            else "Sugar, cups & kitchen supplies"
            if offset % 3 == 1
            else "Green coffee beans refill"
        )
        record_tx(
            business_date=bdate,
            tx_time=time(11, 0),
            entry_kind=EntryKind.OPERATING,
            tx_type=TransactionType.EXPENSE,
            amount=quantize_money(daily_expense),
            description=expense_desc,
            category="Inventory & Supplies",
            payment_method=PaymentMethod.CASH,
        )

        if days_ago == 20:
            record_tx(
                business_date=bdate,
                tx_time=time(12, 20),
                entry_kind=EntryKind.OPERATING,
                tx_type=TransactionType.EXPENSE,
                amount=Decimal("4500.00"),
                description="Shop utilities & internet bill",
                category="Utilities",
                payment_method=PaymentMethod.MOBILE_MONEY,
            )
        if days_ago == 11:
            record_tx(
                business_date=bdate,
                tx_time=time(13, 45),
                entry_kind=EntryKind.OPERATING,
                tx_type=TransactionType.EXPENSE,
                amount=Decimal("1250.00"),
                description="Local courier & delivery fees",
                category="Transport",
                payment_method=PaymentMethod.CASH,
            )

        # Drawer cash movements (non-operating transfers).
        if days_ago == 23:
            record_tx(
                business_date=bdate,
                tx_time=time(8, 10),
                entry_kind=EntryKind.OWNER_CONTRIBUTION,
                tx_type=TransactionType.CASH_IN,
                amount=Decimal("2000.00"),
                description="Owner cash float contribution",
                category="Owner contribution",
                payment_method=PaymentMethod.CASH,
            )
        if days_ago == 16:
            record_tx(
                business_date=bdate,
                tx_time=time(18, 0),
                entry_kind=EntryKind.OWNER_WITHDRAWAL,
                tx_type=TransactionType.CASH_OUT,
                amount=Decimal("800.00"),
                description="Owner personal withdrawal",
                category="Owner withdrawal",
                payment_method=PaymentMethod.CASH,
            )
        if days_ago == 12:
            record_tx(
                business_date=bdate,
                tx_time=time(8, 30),
                entry_kind=EntryKind.BANK_WITHDRAWAL,
                tx_type=TransactionType.CASH_IN,
                amount=Decimal("1500.00"),
                description="Bank withdrawal for small change",
                category="Bank withdrawal",
                payment_method=PaymentMethod.CASH,
            )
        if days_ago == 6:
            record_tx(
                business_date=bdate,
                tx_time=time(17, 50),
                entry_kind=EntryKind.OWNER_WITHDRAWAL,
                tx_type=TransactionType.CASH_OUT,
                amount=Decimal("800.00"),
                description="Owner personal withdrawal",
                category="Owner withdrawal",
                payment_method=PaymentMethod.CASH,
            )
        if is_today:
            record_tx(
                business_date=bdate,
                tx_time=time(16, 45),
                entry_kind=EntryKind.BANK_DEPOSIT,
                tx_type=TransactionType.CASH_OUT,
                amount=Decimal("1500.00"),
                description="Midday cash safe bank deposit",
                category="Bank deposit",
                payment_method=PaymentMethod.CASH,
            )

        # Deterministic Customer Credit (Dubé) history spanning past & current day.
        if days_ago == 22:
            record_sale(
                "mekdes",
                customer=customers["Mekdes Alemu"],
                business_date=bdate,
                tx_time=time(10, 40),
                amount=Decimal("3200.00"),
                description="Office catering coffee box",
                due_date=bdate + timedelta(days=7),
                initial_payment=Decimal("800.00"),
                initial_method=PaymentMethod.CASH,
            )
        elif days_ago == 18:
            record_rep(
                sale=credit_sales_ref["mekdes"],
                customer=customers["Mekdes Alemu"],
                business_date=bdate,
                tx_time=time(15, 20),
                amount=Decimal("1200.00"),
                payment_method=PaymentMethod.MOBILE_MONEY,
                description="Partial repayment — Mekdes Alemu",
            )
        elif days_ago == 15:
            record_rep(
                sale=credit_sales_ref["mekdes"],
                customer=customers["Mekdes Alemu"],
                business_date=bdate,
                tx_time=time(16, 0),
                amount=Decimal("1200.00"),
                payment_method=PaymentMethod.CASH,
                description="Final settlement — Mekdes Alemu",
            )
        elif days_ago == 14:
            record_sale(
                "selamawit",
                customer=customers["Selamawit Bekele"],
                business_date=bdate,
                tx_time=time(11, 20),
                amount=Decimal("4500.00"),
                description="Wholesale roasted beans order",
                due_date=bdate + timedelta(days=10),
                initial_payment=Decimal("1000.00"),
                initial_method=PaymentMethod.CASH,
            )
        elif days_ago == 10:
            record_sale(
                "yusuf",
                customer=customers["Yusuf Adem"],
                business_date=bdate,
                tx_time=time(13, 15),
                amount=Decimal("3600.00"),
                description="Cafe tea & spices supplies",
                due_date=today + timedelta(days=2),
                initial_payment=Decimal("600.00"),
                initial_method=PaymentMethod.MOBILE_MONEY,
            )
        elif days_ago == 9:
            record_rep(
                sale=credit_sales_ref["selamawit"],
                customer=customers["Selamawit Bekele"],
                business_date=bdate,
                tx_time=time(14, 10),
                amount=Decimal("1000.00"),
                payment_method=PaymentMethod.MOBILE_MONEY,
                description="Partial repayment — Selamawit Bekele",
            )
        elif days_ago == 6:
            record_rep(
                sale=credit_sales_ref["yusuf"],
                customer=customers["Yusuf Adem"],
                business_date=bdate,
                tx_time=time(12, 50),
                amount=Decimal("1000.00"),
                payment_method=PaymentMethod.CASH,
                description="Partial cash repayment — Yusuf Adem",
            )
        elif days_ago == 5:
            record_sale(
                "dawit",
                customer=customers["Dawit Tadesse"],
                business_date=bdate,
                tx_time=time(15, 5),
                amount=Decimal("2800.00"),
                description="Monthly roasted coffee supply",
                due_date=today + timedelta(days=5),
            )
        elif is_today:
            record_sale(
                "hanna",
                customer=customers["Hanna Girma"],
                business_date=bdate,
                tx_time=time(10, 30),
                amount=Decimal("2400.00"),
                description="Event refreshments package",
                due_date=today + timedelta(days=7),
                initial_payment=Decimal("900.00"),
                initial_method=PaymentMethod.CASH,
            )
            record_rep(
                sale=credit_sales_ref["yusuf"],
                customer=customers["Yusuf Adem"],
                business_date=bdate,
                tx_time=time(15, 35),
                amount=Decimal("1000.00"),
                payment_method=PaymentMethod.CASH,
                description="Cash repayment — Yusuf Adem",
            )

        db.flush()
        summary = calculate_daily_summary(db, user_id=user_id, business_date=bdate)
        expected_cash = quantize_money(opening_cash + summary.net_drawer_movement)

        if not is_today:
            # Keep drawer balance realistic by sweeping excess cash into bank deposits.
            if expected_cash > Decimal("12000.00"):
                deposit_amount = quantize_money(
                    ((expected_cash - Decimal("4000.00")) // Decimal("500.00")) * Decimal("500.00")
                )
                if deposit_amount >= Decimal("1000.00"):
                    record_tx(
                        business_date=bdate,
                        tx_time=time(17, 30),
                        entry_kind=EntryKind.BANK_DEPOSIT,
                        tx_type=TransactionType.CASH_OUT,
                        amount=deposit_amount,
                        description="End-of-day bank deposit",
                        category="Bank deposit",
                        payment_method=PaymentMethod.CASH,
                    )
                    db.flush()
                    summary = calculate_daily_summary(db, user_id=user_id, business_date=bdate)
                    expected_cash = quantize_money(opening_cash + summary.net_drawer_movement)

            outstanding_as_of = calculate_outstanding_credit(
                db, user_id=user_id, as_of_date=bdate
            )
            difference = (
                DEMO_DISCREPANCY_AMOUNT
                if days_ago == DEMO_DISCREPANCY_OFFSET_DAYS
                else _ZERO
            )
            counted_cash = quantize_money(expected_cash + difference)
            closed_at = datetime.combine(bdate, time(19, 30), tzinfo=ETHIOPIA_TZ).astimezone(UTC)

            closing = DailyClosing(
                user_id=user_id,
                business_date=bdate,
                status=ClosingStatus.CLOSED.value,
                opening_cash=opening_cash,
                counted_cash=counted_cash,
                cash_income_snapshot=summary.cash_income,
                cash_expenses_snapshot=summary.cash_expenses,
                card_income_snapshot=summary.card_income,
                card_expenses_snapshot=summary.card_expenses,
                mobile_money_income_snapshot=summary.mobile_money_income,
                mobile_money_expenses_snapshot=summary.mobile_money_expenses,
                digital_income_snapshot=quantize_money(
                    summary.card_income + summary.mobile_money_income
                ),
                digital_expenses_snapshot=quantize_money(
                    summary.card_expenses + summary.mobile_money_expenses
                ),
                bank_deposits_snapshot=summary.bank_deposits,
                bank_withdrawals_snapshot=summary.bank_withdrawals,
                owner_withdrawals_snapshot=summary.owner_withdrawals,
                owner_contributions_snapshot=summary.owner_contributions,
                credit_sales_snapshot=summary.credit_sales_total,
                credit_initial_cash_snapshot=summary.credit_initial_cash,
                credit_initial_card_snapshot=summary.credit_initial_card,
                credit_initial_mobile_money_snapshot=summary.credit_initial_mobile_money,
                credit_repayments_cash_snapshot=summary.credit_repayments_cash,
                credit_repayments_card_snapshot=summary.credit_repayments_card,
                credit_repayments_mobile_money_snapshot=summary.credit_repayments_mobile_money,
                outstanding_credit_snapshot=outstanding_as_of,
                credit_snapshot_version=CURRENT_CREDIT_SNAPSHOT_VERSION,
                expected_cash_snapshot=expected_cash,
                difference_snapshot=difference,
                closed_at=closed_at,
            )
            db.add(closing)
            closings_count += 1
            opening_cash = counted_cash
        else:
            # Leave current business day open with carried-forward opening cash.
            closing = DailyClosing(
                user_id=user_id,
                business_date=bdate,
                status=ClosingStatus.OPEN.value,
                opening_cash=opening_cash,
                counted_cash=None,
            )
            db.add(closing)
            closings_count += 1

    db.flush()
    return DemoSeedStats(
        reference_date=today,
        days_seeded=DEMO_HISTORY_DAYS,
        transactions_count=tx_count,
        closings_count=closings_count,
        customers_count=len(customers),
        credit_sales_count=credit_sale_count,
        repayments_count=repayment_count,
    )


def create_demo_workspace(
    db: Session,
    *,
    settings: Settings,
    init_key: uuid.UUID | None = None,
) -> tuple[User, bool, DemoSeedStats | None]:
    """
    Create and seed an isolated temporary demo workspace with bounded capacity and
    optional durable `init_key` deduplication for concurrent initialization.

    Returns `(user, reused, seed_stats)`.
    """
    now_utc = datetime.now(UTC)

    # Opportunistic bounded cleanup runs in its own transaction before capacity check.
    try:
        cleanup_expired_demo_workspaces(
            db,
            batch_size=settings.DEMO_CLEANUP_BATCH_SIZE,
            now_utc=now_utc,
        )
    except SQLAlchemyError:
        # Non-fatal if cleanup encounters transient lock contention; capacity check still protects DB.
        pass

    if init_key is not None:
        existing = db.scalar(
            select(User).where(
                User.is_demo.is_(True),
                User.demo_init_key == init_key,
            )
        )
        if existing is not None:
            if existing.demo_expires_at is not None and existing.demo_expires_at > now_utc:
                return existing, True, None
            # Expired workspace survived bounded cleanup batch; clear before reusing key.
            purge_demo_workspace(db, user_id=existing.id)

    active_count = db.scalar(
        select(func.count(User.id)).where(
            User.is_demo.is_(True),
            User.demo_expires_at.is_not(None),
            User.demo_expires_at > now_utc,
        )
    ) or 0
    if active_count >= settings.DEMO_MAX_ACTIVE_WORKSPACES:
        raise DemoCapacityReachedError(
            "Maximum active demo workspaces reached. Please try again shortly."
        )

    expires_at = now_utc + timedelta(minutes=settings.DEMO_SESSION_EXPIRE_MINUTES)
    demo_email = f"demo-{uuid.uuid4().hex}@demo.invalid"
    demo_password = secrets.token_urlsafe(32)

    user = User(
        full_name=DEMO_OWNER_NAME,
        store_name=DEMO_STORE_NAME,
        email=demo_email,
        password_hash=hash_password(demo_password),
        is_demo=True,
        demo_expires_at=expires_at,
        demo_init_key=init_key,
    )
    db.add(user)
    try:
        db.flush()
        stats = seed_demo_workspace_in_tx(db, user_id=user.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        if init_key is not None:
            existing = db.scalar(
                select(User).where(
                    User.is_demo.is_(True),
                    User.demo_init_key == init_key,
                )
            )
            if existing is not None and existing.demo_expires_at is not None and existing.demo_expires_at > datetime.now(UTC):
                return existing, True, None
        raise
    except BaseException:
        db.rollback()
        raise

    db.refresh(user)
    return user, False, stats


def reset_demo_workspace(
    db: Session,
    *,
    user_id: int,
) -> DemoSeedStats:
    """
    Atomically clear and re-seed strictly the caller's own active demo workspace
    without extending its original `demo_expires_at`.
    """
    try:
        user = db.scalar(
            select(User)
            .where(User.id == user_id, User.is_demo.is_(True))
            .with_for_update()
        )
        if user is None:
            db.rollback()
            raise DemoWorkspaceNotFoundError("Demo workspace not found.")

        _delete_user_ledger_rows_fk_safe(db, [user.id])
        stats = seed_demo_workspace_in_tx(db, user_id=user.id)
        db.commit()
        return stats
    except BaseException:
        db.rollback()
        raise

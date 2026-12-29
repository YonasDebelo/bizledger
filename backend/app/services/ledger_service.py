from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.models.credit import CreditRecordStatus, CreditRepayment, CreditSale, Customer
from app.models.transaction import (
    EntryKind,
    PaymentMethod,
    Transaction,
    TransactionStatus,
    TransactionType,
)

CENT = Decimal("0.01")
ZERO = Decimal("0.00")


def quantize_money(value: Decimal | int | str | None) -> Decimal:
    """Normalize a monetary value to 2 decimal places using ROUND_HALF_UP."""
    if value is None:
        return ZERO
    dec = value if isinstance(value, Decimal) else Decimal(str(value))
    return dec.quantize(CENT, rounding=ROUND_HALF_UP)


@dataclass(frozen=True)
class DailyFinancialSummary:
    """
    Immutable Decimal-backed financial totals for one user and business date.

    total_income includes ordinary operating income AND full recognized credit sales
    (entry_kind='credit_sale'). Repayments (entry_kind='credit_repayment') contribute
    zero additional operating income; their cash portion contributes to drawer cash.
    """

    business_date: date
    total_income: Decimal
    total_expenses: Decimal
    net_movement: Decimal
    cash_income: Decimal
    cash_expenses: Decimal
    card_income: Decimal
    card_expenses: Decimal
    mobile_money_income: Decimal
    mobile_money_expenses: Decimal
    bank_deposits: Decimal
    bank_withdrawals: Decimal
    owner_withdrawals: Decimal
    owner_contributions: Decimal
    net_cash_movements: Decimal
    net_drawer_movement: Decimal
    credit_sales_total: Decimal
    credit_initial_cash: Decimal
    credit_initial_card: Decimal
    credit_initial_mobile_money: Decimal
    credit_repayments_cash: Decimal
    credit_repayments_card: Decimal
    credit_repayments_mobile_money: Decimal
    credit_repayments_total: Decimal
    new_unpaid_credit: Decimal
    total_cash_received: Decimal
    total_digital_received: Decimal
    total_money_received: Decimal
    transaction_count: int


def _sum_operating(tx_type: TransactionType, payment_method: PaymentMethod | None = None):
    condition = (Transaction.entry_kind == EntryKind.OPERATING.value) & (
        Transaction.type == tx_type.value
    )
    if payment_method is not None:
        condition = condition & (Transaction.payment_method == payment_method.value)
    return func.coalesce(
        func.sum(case((condition, Transaction.amount), else_=ZERO)),
        ZERO,
    )


def _sum_entry_kind(entry_kind: EntryKind):
    return func.coalesce(
        func.sum(case((Transaction.entry_kind == entry_kind.value, Transaction.amount), else_=ZERO)),
        ZERO,
    )


def _sum_credit_repayment(*, is_initial: bool, payment_method: PaymentMethod):
    condition = (
        (Transaction.entry_kind == EntryKind.CREDIT_REPAYMENT.value)
        & (Transaction.payment_method == payment_method.value)
        & (CreditRepayment.is_initial_payment.is_(is_initial))
        & (CreditRepayment.status == CreditRecordStatus.ACTIVE.value)
    )
    return func.coalesce(
        func.sum(case((condition, Transaction.amount), else_=ZERO)),
        ZERO,
    )


def calculate_daily_summary(
    db: Session,
    *,
    user_id: int,
    business_date: date,
) -> DailyFinancialSummary:
    """Compute authoritative daily operating, credit, and drawer totals in PostgreSQL via Decimal math."""
    stmt = (
        select(
            func.count(Transaction.id).label("transaction_count"),
            _sum_operating(TransactionType.INCOME).label("ordinary_income"),
            _sum_operating(TransactionType.EXPENSE).label("total_expenses"),
            _sum_operating(TransactionType.INCOME, PaymentMethod.CASH).label("cash_income"),
            _sum_operating(TransactionType.EXPENSE, PaymentMethod.CASH).label("cash_expenses"),
            _sum_operating(TransactionType.INCOME, PaymentMethod.CARD).label("card_income"),
            _sum_operating(TransactionType.EXPENSE, PaymentMethod.CARD).label("card_expenses"),
            _sum_operating(TransactionType.INCOME, PaymentMethod.MOBILE_MONEY).label(
                "mobile_money_income"
            ),
            _sum_operating(TransactionType.EXPENSE, PaymentMethod.MOBILE_MONEY).label(
                "mobile_money_expenses"
            ),
            _sum_entry_kind(EntryKind.BANK_DEPOSIT).label("bank_deposits"),
            _sum_entry_kind(EntryKind.BANK_WITHDRAWAL).label("bank_withdrawals"),
            _sum_entry_kind(EntryKind.OWNER_WITHDRAWAL).label("owner_withdrawals"),
            _sum_entry_kind(EntryKind.OWNER_CONTRIBUTION).label("owner_contributions"),
            _sum_entry_kind(EntryKind.CREDIT_SALE).label("credit_sales_total"),
            _sum_credit_repayment(is_initial=True, payment_method=PaymentMethod.CASH).label(
                "credit_initial_cash"
            ),
            _sum_credit_repayment(is_initial=True, payment_method=PaymentMethod.CARD).label(
                "credit_initial_card"
            ),
            _sum_credit_repayment(
                is_initial=True, payment_method=PaymentMethod.MOBILE_MONEY
            ).label("credit_initial_mobile_money"),
            _sum_credit_repayment(is_initial=False, payment_method=PaymentMethod.CASH).label(
                "credit_repayments_cash"
            ),
            _sum_credit_repayment(is_initial=False, payment_method=PaymentMethod.CARD).label(
                "credit_repayments_card"
            ),
            _sum_credit_repayment(
                is_initial=False, payment_method=PaymentMethod.MOBILE_MONEY
            ).label("credit_repayments_mobile_money"),
        )
        .select_from(Transaction)
        .outerjoin(
            CreditRepayment,
            (CreditRepayment.transaction_id == Transaction.id)
            & (CreditRepayment.user_id == Transaction.user_id),
        )
        .where(
            Transaction.user_id == user_id,
            Transaction.business_date == business_date,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
    )

    row = db.execute(stmt).one()

    ordinary_income = quantize_money(row.ordinary_income)
    credit_sales_total = quantize_money(row.credit_sales_total)
    total_income = quantize_money(ordinary_income + credit_sales_total)
    total_expenses = quantize_money(row.total_expenses)
    net_movement = quantize_money(total_income - total_expenses)

    cash_income = quantize_money(row.cash_income)
    cash_expenses = quantize_money(row.cash_expenses)
    card_income = quantize_money(row.card_income)
    card_expenses = quantize_money(row.card_expenses)
    mobile_money_income = quantize_money(row.mobile_money_income)
    mobile_money_expenses = quantize_money(row.mobile_money_expenses)

    credit_initial_cash = quantize_money(row.credit_initial_cash)
    credit_initial_card = quantize_money(row.credit_initial_card)
    credit_initial_mobile_money = quantize_money(row.credit_initial_mobile_money)
    credit_repayments_cash = quantize_money(row.credit_repayments_cash)
    credit_repayments_card = quantize_money(row.credit_repayments_card)
    credit_repayments_mobile_money = quantize_money(row.credit_repayments_mobile_money)

    credit_initial_total = quantize_money(
        credit_initial_cash + credit_initial_card + credit_initial_mobile_money
    )
    credit_repayments_total = quantize_money(
        credit_initial_total
        + credit_repayments_cash
        + credit_repayments_card
        + credit_repayments_mobile_money
    )
    new_unpaid_credit = quantize_money(credit_sales_total - credit_initial_total)

    total_cash_received = quantize_money(
        cash_income + credit_initial_cash + credit_repayments_cash
    )
    total_digital_received = quantize_money(
        card_income
        + mobile_money_income
        + credit_initial_card
        + credit_initial_mobile_money
        + credit_repayments_card
        + credit_repayments_mobile_money
    )
    total_money_received = quantize_money(total_cash_received + total_digital_received)

    bank_deposits = quantize_money(row.bank_deposits)
    bank_withdrawals = quantize_money(row.bank_withdrawals)
    owner_withdrawals = quantize_money(row.owner_withdrawals)
    owner_contributions = quantize_money(row.owner_contributions)

    net_cash_movements = quantize_money(
        bank_withdrawals + owner_contributions - bank_deposits - owner_withdrawals
    )
    net_drawer_movement = quantize_money(
        total_cash_received - cash_expenses + net_cash_movements
    )

    return DailyFinancialSummary(
        business_date=business_date,
        total_income=total_income,
        total_expenses=total_expenses,
        net_movement=net_movement,
        cash_income=cash_income,
        cash_expenses=cash_expenses,
        card_income=card_income,
        card_expenses=card_expenses,
        mobile_money_income=mobile_money_income,
        mobile_money_expenses=mobile_money_expenses,
        bank_deposits=bank_deposits,
        bank_withdrawals=bank_withdrawals,
        owner_withdrawals=owner_withdrawals,
        owner_contributions=owner_contributions,
        net_cash_movements=net_cash_movements,
        net_drawer_movement=net_drawer_movement,
        credit_sales_total=credit_sales_total,
        credit_initial_cash=credit_initial_cash,
        credit_initial_card=credit_initial_card,
        credit_initial_mobile_money=credit_initial_mobile_money,
        credit_repayments_cash=credit_repayments_cash,
        credit_repayments_card=credit_repayments_card,
        credit_repayments_mobile_money=credit_repayments_mobile_money,
        credit_repayments_total=credit_repayments_total,
        new_unpaid_credit=new_unpaid_credit,
        total_cash_received=total_cash_received,
        total_digital_received=total_digital_received,
        total_money_received=total_money_received,
        transaction_count=int(row.transaction_count or 0),
    )


def calculate_outstanding_credit(
    db: Session,
    *,
    user_id: int,
    as_of_date: date | None = None,
) -> Decimal:
    """
    Compute exact outstanding customer receivables for user_id.

    If as_of_date is supplied, only credit sales and repayments with business_date <= as_of_date
    are included so historical reports are never distorted by later repayments.
    """
    sales_stmt = (
        select(func.coalesce(func.sum(Transaction.amount), ZERO))
        .select_from(CreditSale)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .where(
            CreditSale.user_id == user_id,
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
    )
    repayments_stmt = (
        select(func.coalesce(func.sum(Transaction.amount), ZERO))
        .select_from(CreditRepayment)
        .join(CreditSale, CreditSale.id == CreditRepayment.credit_sale_id)
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
    )
    if as_of_date is not None:
        sales_stmt = sales_stmt.where(Transaction.business_date <= as_of_date)
        repayments_stmt = repayments_stmt.where(Transaction.business_date <= as_of_date)

    total_sales = quantize_money(db.scalar(sales_stmt))
    total_repaid = quantize_money(db.scalar(repayments_stmt))
    return quantize_money(max(ZERO, total_sales - total_repaid))


def calculate_overdue_credit_metrics(
    db: Session,
    *,
    user_id: int,
    as_of_date: date,
) -> tuple[Decimal, int]:
    """Return (overdue_amount, overdue_customer_count) as of as_of_date using a single query."""
    paid_subq = (
        select(
            CreditRepayment.credit_sale_id.label("sale_id"),
            func.coalesce(func.sum(Transaction.amount), ZERO).label("paid_amount"),
        )
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
            Transaction.business_date <= as_of_date,
        )
        .group_by(CreditRepayment.credit_sale_id)
        .subquery()
    )
    outstanding_expr = Transaction.amount - func.coalesce(paid_subq.c.paid_amount, ZERO)
    stmt = (
        select(
            func.coalesce(func.sum(outstanding_expr), ZERO).label("overdue_amount"),
            func.count(func.distinct(CreditSale.customer_id)).label("overdue_customer_count"),
        )
        .select_from(CreditSale)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .outerjoin(paid_subq, paid_subq.c.sale_id == CreditSale.id)
        .where(
            CreditSale.user_id == user_id,
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
            Transaction.business_date <= as_of_date,
            CreditSale.due_date.is_not(None),
            CreditSale.due_date < as_of_date,
            outstanding_expr > ZERO,
        )
    )
    row = db.execute(stmt).one()
    return quantize_money(row.overdue_amount), int(row.overdue_customer_count or 0)


def build_transaction_credit_metadata(
    db: Session,
    *,
    user_id: int,
    transactions: list[Transaction],
) -> dict[int, dict[str, int | str | None]]:
    """Fetch linked credit_sale / credit_repayment / customer names in one batched query (no N+1)."""
    credit_tx_ids = [
        tx.id
        for tx in transactions
        if tx.entry_kind in (EntryKind.CREDIT_SALE.value, EntryKind.CREDIT_REPAYMENT.value)
    ]
    if not credit_tx_ids:
        return {}

    metadata: dict[int, dict[str, int | str | None]] = {}

    sale_rows = db.execute(
        select(
            CreditSale.transaction_id,
            CreditSale.id.label("sale_id"),
            Customer.id.label("customer_id"),
            Customer.name.label("customer_name"),
        )
        .join(
            Customer,
            (Customer.id == CreditSale.customer_id) & (Customer.user_id == CreditSale.user_id),
        )
        .where(CreditSale.user_id == user_id, CreditSale.transaction_id.in_(credit_tx_ids))
    ).all()
    for row in sale_rows:
        metadata[row.transaction_id] = {
            "credit_sale_id": row.sale_id,
            "credit_repayment_id": None,
            "customer_id": row.customer_id,
            "customer_name": row.customer_name,
        }

    repay_rows = db.execute(
        select(
            CreditRepayment.transaction_id,
            CreditRepayment.id.label("repayment_id"),
            CreditRepayment.credit_sale_id.label("sale_id"),
            Customer.id.label("customer_id"),
            Customer.name.label("customer_name"),
        )
        .join(
            CreditSale,
            (CreditSale.id == CreditRepayment.credit_sale_id)
            & (CreditSale.user_id == CreditRepayment.user_id),
        )
        .join(
            Customer,
            (Customer.id == CreditSale.customer_id) & (Customer.user_id == CreditSale.user_id),
        )
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.transaction_id.in_(credit_tx_ids),
        )
    ).all()
    for row in repay_rows:
        metadata[row.transaction_id] = {
            "credit_sale_id": row.sale_id,
            "credit_repayment_id": row.repayment_id,
            "customer_id": row.customer_id,
            "customer_name": row.customer_name,
        }

    return metadata


def get_recent_transactions(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    limit: int = 5,
) -> list[Transaction]:
    """Return the most recent valid ledger entries for the user and business date."""
    stmt = (
        select(Transaction)
        .where(
            Transaction.user_id == user_id,
            Transaction.business_date == business_date,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
        .order_by(Transaction.transaction_time.desc(), Transaction.id.desc())
        .limit(limit)
    )
    return list(db.scalars(stmt).all())

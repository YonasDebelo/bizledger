from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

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

    Note: transaction_count counts all qualifying Completed ledger entries (both operating
    income/expense entries and non-operating physical cash movements) on that business_date.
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


def calculate_daily_summary(
    db: Session,
    *,
    user_id: int,
    business_date: date,
) -> DailyFinancialSummary:
    """Compute authoritative daily operating and drawer totals in PostgreSQL via Decimal math."""
    stmt = select(
        func.count(Transaction.id).label("transaction_count"),
        _sum_operating(TransactionType.INCOME).label("total_income"),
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
    ).where(
        Transaction.user_id == user_id,
        Transaction.business_date == business_date,
        Transaction.status == TransactionStatus.COMPLETED.value,
    )

    row = db.execute(stmt).one()

    total_income = quantize_money(row.total_income)
    total_expenses = quantize_money(row.total_expenses)
    net_movement = quantize_money(total_income - total_expenses)
    cash_income = quantize_money(row.cash_income)
    cash_expenses = quantize_money(row.cash_expenses)

    bank_deposits = quantize_money(row.bank_deposits)
    bank_withdrawals = quantize_money(row.bank_withdrawals)
    owner_withdrawals = quantize_money(row.owner_withdrawals)
    owner_contributions = quantize_money(row.owner_contributions)

    net_cash_movements = quantize_money(
        bank_withdrawals + owner_contributions - bank_deposits - owner_withdrawals
    )
    net_drawer_movement = quantize_money(cash_income - cash_expenses + net_cash_movements)

    return DailyFinancialSummary(
        business_date=business_date,
        total_income=total_income,
        total_expenses=total_expenses,
        net_movement=net_movement,
        cash_income=cash_income,
        cash_expenses=cash_expenses,
        card_income=quantize_money(row.card_income),
        card_expenses=quantize_money(row.card_expenses),
        mobile_money_income=quantize_money(row.mobile_money_income),
        mobile_money_expenses=quantize_money(row.mobile_money_expenses),
        bank_deposits=bank_deposits,
        bank_withdrawals=bank_withdrawals,
        owner_withdrawals=owner_withdrawals,
        owner_contributions=owner_contributions,
        net_cash_movements=net_cash_movements,
        net_drawer_movement=net_drawer_movement,
        transaction_count=int(row.transaction_count or 0),
    )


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

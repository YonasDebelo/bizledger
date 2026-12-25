from datetime import date

from pydantic import BaseModel, field_serializer
from decimal import Decimal

from app.schemas.transaction import TransactionResponse


def _fmt_decimal(value: Decimal) -> str:
    return f"{value:.2f}"


class DashboardSummaryResponse(BaseModel):
    """Authoritative daily financial summary and recent transactions for a business date."""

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
    recent_transactions: list[TransactionResponse]

    @field_serializer(
        "total_income",
        "total_expenses",
        "net_movement",
        "cash_income",
        "cash_expenses",
        "card_income",
        "card_expenses",
        "mobile_money_income",
        "mobile_money_expenses",
        "bank_deposits",
        "bank_withdrawals",
        "owner_withdrawals",
        "owner_contributions",
        "net_cash_movements",
        "net_drawer_movement",
    )
    def serialize_money(self, value: Decimal) -> str:
        return _fmt_decimal(value)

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
    credit_sales_total: Decimal = Decimal("0.00")
    credit_initial_cash: Decimal = Decimal("0.00")
    credit_initial_card: Decimal = Decimal("0.00")
    credit_initial_mobile_money: Decimal = Decimal("0.00")
    credit_repayments_cash: Decimal = Decimal("0.00")
    credit_repayments_card: Decimal = Decimal("0.00")
    credit_repayments_mobile_money: Decimal = Decimal("0.00")
    credit_repayments_total: Decimal = Decimal("0.00")
    new_unpaid_credit: Decimal = Decimal("0.00")
    total_cash_received: Decimal = Decimal("0.00")
    total_digital_received: Decimal = Decimal("0.00")
    total_money_received: Decimal = Decimal("0.00")
    outstanding_credit_as_of_date: Decimal = Decimal("0.00")
    outstanding_credit_current: Decimal = Decimal("0.00")
    overdue_credit_amount: Decimal = Decimal("0.00")
    overdue_customer_count: int = 0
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
        "credit_sales_total",
        "credit_initial_cash",
        "credit_initial_card",
        "credit_initial_mobile_money",
        "credit_repayments_cash",
        "credit_repayments_card",
        "credit_repayments_mobile_money",
        "credit_repayments_total",
        "new_unpaid_credit",
        "total_cash_received",
        "total_digital_received",
        "total_money_received",
        "outstanding_credit_as_of_date",
        "outstanding_credit_current",
        "overdue_credit_amount",
    )
    def serialize_money(self, value: Decimal) -> str:
        return _fmt_decimal(value)

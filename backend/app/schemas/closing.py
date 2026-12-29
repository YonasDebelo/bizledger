from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_serializer, field_validator

from app.models.daily_closing import ClosingStatus


def _quantize_non_negative(value: Decimal) -> Decimal:
    if not value.is_finite():
        raise ValueError("Amount must be a finite decimal number")
    return value.quantize(Decimal("0.01"))


class OpeningCashUpdate(BaseModel):
    """Payload to set or update opening cash while a business day is open."""

    opening_cash: Decimal = Field(..., ge=Decimal("0"), max_digits=12, decimal_places=2)

    @field_validator("opening_cash")
    @classmethod
    def validate_opening_cash(cls, value: Decimal) -> Decimal:
        return _quantize_non_negative(value)


class CountedCashUpdate(BaseModel):
    """Payload to save counted physical cash while a business day is open."""

    counted_cash: Decimal = Field(..., ge=Decimal("0"), max_digits=12, decimal_places=2)
    opening_cash: Decimal | None = Field(
        default=None,
        ge=Decimal("0"),
        max_digits=12,
        decimal_places=2,
    )

    @field_validator("counted_cash")
    @classmethod
    def validate_counted_cash(cls, value: Decimal) -> Decimal:
        return _quantize_non_negative(value)

    @field_validator("opening_cash")
    @classmethod
    def validate_optional_opening_cash(cls, value: Decimal | None) -> Decimal | None:
        return _quantize_non_negative(value) if value is not None else None


class CloseDayRequest(BaseModel):
    """Payload to close a business day and persist its authoritative reconciliation snapshot."""

    counted_cash: Decimal = Field(..., ge=Decimal("0"), max_digits=12, decimal_places=2)
    opening_cash: Decimal | None = Field(
        default=None,
        ge=Decimal("0"),
        max_digits=12,
        decimal_places=2,
    )

    @field_validator("counted_cash")
    @classmethod
    def validate_counted_cash(cls, value: Decimal) -> Decimal:
        return _quantize_non_negative(value)

    @field_validator("opening_cash")
    @classmethod
    def validate_optional_opening_cash(cls, value: Decimal | None) -> Decimal | None:
        return _quantize_non_negative(value) if value is not None else None


class DailyClosingResponse(BaseModel):
    """Authoritative daily cash reconciliation status and totals."""

    business_date: date
    status: ClosingStatus
    opening_cash_status: Literal["set", "carried_forward", "first_day", "previous_day_open"]
    carried_from_date: date | None = None
    previous_open_date: date | None = None
    prior_closed_date: date | None = None
    prior_closed_counted_cash: Decimal | None = None
    opening_cash_mismatch: bool = False

    opening_cash: Decimal | None
    cash_income: Decimal
    cash_expenses: Decimal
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
    credit_metrics_available: bool = True
    expected_cash: Decimal | None
    counted_cash: Decimal | None
    difference: Decimal | None
    difference_status: Literal["balanced", "overage", "shortfall"] | None = None

    card_income: Decimal
    card_expenses: Decimal
    mobile_money_income: Decimal
    mobile_money_expenses: Decimal
    digital_income: Decimal
    digital_expenses: Decimal
    closed_at: datetime | None = None

    @field_serializer(
        "opening_cash",
        "prior_closed_counted_cash",
        "cash_income",
        "cash_expenses",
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
        "expected_cash",
        "counted_cash",
        "difference",
        "card_income",
        "card_expenses",
        "mobile_money_income",
        "mobile_money_expenses",
        "digital_income",
        "digital_expenses",
    )
    def serialize_optional_money(self, value: Decimal | None) -> str | None:
        if value is None:
            return None
        return f"{value:.2f}"

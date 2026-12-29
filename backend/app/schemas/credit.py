from datetime import date, datetime, time
from decimal import Decimal
import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator, model_validator

from app.models.credit import CreditRecordStatus
from app.models.transaction import PaymentMethod


def _fmt_money(value: Decimal | None) -> str | None:
    if value is None:
        return None
    return f"{value:.2f}"


def _quantize_money(value: Decimal) -> Decimal:
    if not value.is_finite():
        raise ValueError("Amount must be a finite decimal number")
    return value.quantize(Decimal("0.01"))


class CustomerCreate(BaseModel):
    """Payload for creating a store customer."""

    name: str = Field(..., min_length=1, max_length=120)
    phone: str | None = Field(default=None, max_length=40)
    notes: str | None = Field(default=None, max_length=500)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Customer name cannot be blank")
        return cleaned

    @field_validator("phone", "notes")
    @classmethod
    def strip_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class CustomerUpdate(CustomerCreate):
    """Payload for updating customer details."""


class CustomerSummaryResponse(BaseModel):
    """Customer row enriched with exact computed receivable balances."""

    id: int
    name: str
    phone: str | None
    notes: str | None
    outstanding_balance: Decimal
    as_of_outstanding: Decimal
    total_credit_sales: Decimal
    total_repaid: Decimal
    overdue_amount: Decimal
    overdue_count: int
    active_sale_count: int
    last_activity_date: date | None
    status: Literal["overdue", "owing", "settled"]
    created_at: datetime
    updated_at: datetime

    @field_serializer(
        "outstanding_balance",
        "as_of_outstanding",
        "total_credit_sales",
        "total_repaid",
        "overdue_amount",
    )
    def serialize_money(self, value: Decimal) -> str:
        return f"{value:.2f}"


class CustomerListResponse(BaseModel):
    items: list[CustomerSummaryResponse]
    total: int
    page: int
    page_size: int
    total_pages: int

    @classmethod
    def build(
        cls,
        items: list[CustomerSummaryResponse],
        total: int,
        page: int,
        page_size: int,
    ) -> "CustomerListResponse":
        total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
        return cls(
            items=items,
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )


class CreditRepaymentResponse(BaseModel):
    id: int
    credit_sale_id: int
    transaction_id: int
    customer_id: int
    customer_name: str
    amount: Decimal
    payment_method: PaymentMethod
    business_date: date
    transaction_time: time
    description: str
    is_initial_payment: bool
    status: CreditRecordStatus
    voided_at: datetime | None = None
    void_reason: str | None = None
    created_at: datetime
    updated_at: datetime

    @field_serializer("amount")
    def serialize_amount(self, value: Decimal) -> str:
        return f"{value:.2f}"

    @field_serializer("transaction_time")
    def serialize_time(self, value: time) -> str:
        if value.microsecond:
            return value.isoformat(timespec="microseconds")
        return value.strftime("%H:%M:%S")


class CreditSaleCreate(BaseModel):
    """Payload to record a completed commercial credit sale (Dubé) with optional immediate payment."""

    customer_id: int = Field(..., ge=1)
    description: str = Field(..., min_length=1, max_length=255)
    category: str | None = Field(default="Sales", max_length=80)
    amount: Decimal = Field(..., gt=Decimal("0"), max_digits=12, decimal_places=2)
    initial_payment_amount: Decimal = Field(
        default=Decimal("0.00"), ge=Decimal("0"), max_digits=12, decimal_places=2
    )
    initial_payment_method: PaymentMethod | None = None
    business_date: date
    transaction_time: time
    due_date: date | None = None

    @field_validator("description")
    @classmethod
    def strip_description(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("category")
    @classmethod
    def strip_category(cls, value: str | None) -> str:
        if value is None:
            return "Sales"
        cleaned = value.strip()
        return cleaned or "Sales"

    @field_validator("amount", "initial_payment_amount")
    @classmethod
    def validate_money(cls, value: Decimal) -> Decimal:
        return _quantize_money(value)

    @field_validator("transaction_time")
    @classmethod
    def validate_naive_time(cls, value: time) -> time:
        if value.tzinfo is not None:
            raise ValueError("Transaction time must not include a timezone offset")
        return value

    @model_validator(mode="after")
    def validate_credit_rules(self) -> "CreditSaleCreate":
        if self.initial_payment_amount > self.amount:
            raise ValueError("Immediate payment cannot exceed the total sale amount")
        if self.initial_payment_amount > Decimal("0.00"):
            if self.initial_payment_method is None:
                raise ValueError("Payment method is required when an immediate payment is entered")
        else:
            self.initial_payment_method = None
        if self.due_date is not None and self.due_date < self.business_date:
            raise ValueError("Due date cannot be earlier than the sale business date")
        return self


class CreditSaleUpdate(BaseModel):
    """Safe correction payload for an active credit sale while its business day is open."""

    description: str | None = Field(default=None, min_length=1, max_length=255)
    category: str | None = Field(default=None, max_length=80)
    amount: Decimal | None = Field(default=None, gt=Decimal("0"), max_digits=12, decimal_places=2)
    due_date: date | None = None
    clear_due_date: bool = False

    @field_validator("description")
    @classmethod
    def strip_description(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("category")
    @classmethod
    def strip_category(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("amount")
    @classmethod
    def validate_optional_amount(cls, value: Decimal | None) -> Decimal | None:
        return _quantize_money(value) if value is not None else None


class CreditRepaymentCreate(BaseModel):
    """Payload to record a partial or full repayment against a credit sale."""

    amount: Decimal = Field(..., gt=Decimal("0"), max_digits=12, decimal_places=2)
    payment_method: PaymentMethod
    business_date: date
    transaction_time: time
    description: str | None = Field(default=None, max_length=255)

    @field_validator("amount")
    @classmethod
    def validate_amount(cls, value: Decimal) -> Decimal:
        return _quantize_money(value)

    @field_validator("description")
    @classmethod
    def strip_description(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("transaction_time")
    @classmethod
    def validate_naive_time(cls, value: time) -> time:
        if value.tzinfo is not None:
            raise ValueError("Transaction time must not include a timezone offset")
        return value


class VoidReasonRequest(BaseModel):
    """Optional reason recorded when reversing a credit sale or repayment."""

    reason: str | None = Field(default=None, max_length=255)

    @field_validator("reason")
    @classmethod
    def strip_reason(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class CreditSaleResponse(BaseModel):
    id: int
    customer_id: int
    customer_name: str
    transaction_id: int
    description: str
    category: str
    original_amount: Decimal
    initial_payment_amount: Decimal
    paid_amount: Decimal
    as_of_paid_amount: Decimal
    outstanding_amount: Decimal
    as_of_outstanding_amount: Decimal
    business_date: date
    transaction_time: time
    due_date: date | None
    status: CreditRecordStatus
    payment_status: Literal["voided", "settled", "overdue", "partial", "unpaid"]
    is_overdue: bool
    voided_at: datetime | None = None
    void_reason: str | None = None
    created_at: datetime
    updated_at: datetime
    repayments: list[CreditRepaymentResponse] = Field(default_factory=list)

    @field_serializer(
        "original_amount",
        "initial_payment_amount",
        "paid_amount",
        "as_of_paid_amount",
        "outstanding_amount",
        "as_of_outstanding_amount",
    )
    def serialize_money(self, value: Decimal) -> str:
        return f"{value:.2f}"

    @field_serializer("transaction_time")
    def serialize_time(self, value: time) -> str:
        if value.microsecond:
            return value.isoformat(timespec="microseconds")
        return value.strftime("%H:%M:%S")


class CreditSaleListResponse(BaseModel):
    items: list[CreditSaleResponse]
    total: int
    page: int
    page_size: int
    total_pages: int

    @classmethod
    def build(
        cls,
        items: list[CreditSaleResponse],
        total: int,
        page: int,
        page_size: int,
    ) -> "CreditSaleListResponse":
        total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
        return cls(
            items=items,
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )


class CustomerDetailResponse(BaseModel):
    customer: CustomerSummaryResponse
    credit_sales: list[CreditSaleResponse]
    repayments: list[CreditRepaymentResponse]


class CreditSummaryResponse(BaseModel):
    as_of_date: date
    period: Literal["day", "7d", "30d"]
    period_start: date
    period_end: date
    total_outstanding_as_of: Decimal
    total_outstanding_current: Decimal
    credit_issued_in_period: Decimal
    new_unpaid_credit_in_period: Decimal
    initial_payments_in_period: Decimal
    repayments_received_in_period: Decimal
    subsequent_repayments_in_period: Decimal
    repayments_cash_in_period: Decimal
    repayments_digital_in_period: Decimal
    customers_with_outstanding: int
    overdue_balance: Decimal
    overdue_sale_count: int
    overdue_customer_count: int

    @field_serializer(
        "total_outstanding_as_of",
        "total_outstanding_current",
        "credit_issued_in_period",
        "new_unpaid_credit_in_period",
        "initial_payments_in_period",
        "repayments_received_in_period",
        "subsequent_repayments_in_period",
        "repayments_cash_in_period",
        "repayments_digital_in_period",
        "overdue_balance",
    )
    def serialize_money(self, value: Decimal) -> str:
        return f"{value:.2f}"


class CreditSaleIdempotencyReplayResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int

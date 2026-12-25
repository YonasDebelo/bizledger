from datetime import date, datetime, time
from decimal import Decimal
import math

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from app.models.transaction import PaymentMethod, TransactionStatus, TransactionType


class TransactionBase(BaseModel):
    """Shared validated fields for creating or updating a ledger transaction."""

    type: TransactionType
    description: str = Field(..., min_length=1, max_length=255)
    category: str = Field(default="Sales", min_length=1, max_length=80)
    amount: Decimal = Field(..., gt=Decimal("0"), max_digits=12, decimal_places=2)
    payment_method: PaymentMethod
    business_date: date
    transaction_time: time

    @field_validator("description", "category")
    @classmethod
    def strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("amount")
    @classmethod
    def quantize_amount(cls, value: Decimal) -> Decimal:
        if not value.is_finite():
            raise ValueError("Amount must be a finite decimal number")
        return value.quantize(Decimal("0.01"))

    @field_validator("transaction_time")
    @classmethod
    def validate_naive_transaction_time(cls, value: time) -> time:
        if value.tzinfo is not None:
            raise ValueError("Transaction time must not include a timezone offset")
        return value


class TransactionCreate(TransactionBase):
    """Payload for creating a transaction."""


class TransactionUpdate(TransactionBase):
    """Payload for updating an existing transaction."""


class TransactionResponse(BaseModel):
    """Serialized transaction returned by the API with fixed-decimal amount string."""

    id: int
    business_date: date
    transaction_time: time
    type: TransactionType
    amount: Decimal
    description: str
    category: str
    payment_method: PaymentMethod
    status: TransactionStatus
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

    @field_serializer("amount")
    def serialize_amount(self, value: Decimal) -> str:
        return f"{value:.2f}"

    @field_serializer("transaction_time")
    def serialize_time(self, value: time) -> str:
        if value.microsecond:
            return value.isoformat(timespec="microseconds")
        return value.strftime("%H:%M:%S")


class TransactionListResponse(BaseModel):
    """Paginated list of transactions for the authenticated user."""

    items: list[TransactionResponse]
    total: int
    page: int
    page_size: int
    total_pages: int

    @classmethod
    def build(
        cls,
        items: list[TransactionResponse],
        total: int,
        page: int,
        page_size: int,
    ) -> "TransactionListResponse":
        total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
        return cls(
            items=items,
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )

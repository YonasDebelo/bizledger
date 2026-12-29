from datetime import date, datetime, time
from decimal import Decimal
import math

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator, model_validator

from app.models.transaction import (
    EntryKind,
    PaymentMethod,
    TransactionStatus,
    TransactionType,
    resolve_classification_fields,
)


class TransactionBase(BaseModel):
    """Shared validated fields for creating or updating a ledger transaction."""

    description: str = Field(..., min_length=1, max_length=255)
    category: str | None = Field(default=None, max_length=80)
    amount: Decimal = Field(..., gt=Decimal("0"), max_digits=12, decimal_places=2)
    business_date: date
    transaction_time: time

    @field_validator("description")
    @classmethod
    def strip_description(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("category")
    @classmethod
    def strip_optional_category(cls, value: str | None) -> str | None:
        if value is None:
            return None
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
    """Payload for creating an operating transaction or physical cash movement."""

    entry_kind: EntryKind = EntryKind.OPERATING
    type: TransactionType | None = None
    payment_method: PaymentMethod | None = None

    @model_validator(mode="after")
    def validate_and_normalize_classification(self) -> "TransactionCreate":
        resolved_type, resolved_method, resolved_category = resolve_classification_fields(
            entry_kind=self.entry_kind,
            tx_type=self.type,
            payment_method=self.payment_method,
            category=self.category,
        )
        self.type = resolved_type
        self.payment_method = resolved_method
        self.category = resolved_category
        return self


class TransactionUpdate(TransactionBase):
    """
    Payload for updating an existing ledger entry.

    entry_kind may be omitted by legacy operating-transaction callers (preserving the stored
    entry_kind), or explicitly provided to keep or intentionally reclassify an entry.
    """

    entry_kind: EntryKind | None = None
    type: TransactionType | None = None
    payment_method: PaymentMethod | None = None

    @model_validator(mode="after")
    def validate_explicit_classification_if_present(self) -> "TransactionUpdate":
        if self.entry_kind is not None:
            resolved_type, resolved_method, resolved_category = resolve_classification_fields(
                entry_kind=self.entry_kind,
                tx_type=self.type,
                payment_method=self.payment_method,
                category=self.category,
            )
            self.type = resolved_type
            self.payment_method = resolved_method
            self.category = resolved_category
        return self


class TransactionResponse(BaseModel):
    """Serialized transaction returned by the API with fixed-decimal amount string."""

    id: int
    business_date: date
    transaction_time: time
    entry_kind: EntryKind
    type: TransactionType
    amount: Decimal
    description: str
    category: str
    payment_method: PaymentMethod | None
    status: TransactionStatus
    credit_sale_id: int | None = None
    credit_repayment_id: int | None = None
    customer_id: int | None = None
    customer_name: str | None = None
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

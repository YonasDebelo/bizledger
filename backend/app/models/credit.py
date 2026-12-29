from datetime import date, datetime
from enum import StrEnum
from typing import TYPE_CHECKING
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.transaction import Transaction
    from app.models.user import User


class CreditRecordStatus(StrEnum):
    ACTIVE = "active"
    VOIDED = "voided"


class CreditIdempotencyOperation(StrEnum):
    CREDIT_SALE_CREATE = "credit_sale_create"
    CREDIT_REPAYMENT_CREATE = "credit_repayment_create"


class Customer(Base):
    """Store-owner-scoped customer profile for Dubé (customer credit) tracking."""

    __tablename__ = "customers"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_customers_id_user"),
        Index("ix_customers_user_name", "user_id", "name"),
        CheckConstraint("char_length(btrim(name)) > 0", name="ck_customers_name_non_blank"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    notes: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    user: Mapped["User"] = relationship(back_populates="customers")
    credit_sales: Mapped[list["CreditSale"]] = relationship(
        back_populates="customer",
        overlaps="user,credit_sales",
    )


class CreditSale(Base):
    """
    Commercial sale sold on credit (Dubé).

    The single authoritative sale amount, business_date, transaction_time, category,
    and description live on the uniquely linked Transaction row (entry_kind='credit_sale').
    """

    __tablename__ = "credit_sales"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_credit_sales_id_user"),
        UniqueConstraint("transaction_id", name="uq_credit_sales_transaction_id"),
        ForeignKeyConstraint(
            ["customer_id", "user_id"],
            ["customers.id", "customers.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_sales_customer_user",
        ),
        ForeignKeyConstraint(
            ["transaction_id", "user_id"],
            ["transactions.id", "transactions.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_sales_transaction_user",
        ),
        Index("ix_credit_sales_user_customer", "user_id", "customer_id"),
        Index("ix_credit_sales_user_due_date", "user_id", "due_date"),
        Index("ix_credit_sales_user_status", "user_id", "status"),
        CheckConstraint("status IN ('active', 'voided')", name="ck_credit_sales_status_valid"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    customer_id: Mapped[int] = mapped_column(nullable=False)
    transaction_id: Mapped[int] = mapped_column(nullable=False)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default=CreditRecordStatus.ACTIVE.value,
        server_default=CreditRecordStatus.ACTIVE.value,
    )
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    void_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    user: Mapped["User"] = relationship(
        back_populates="credit_sales",
        overlaps="credit_sales,customer",
    )
    customer: Mapped["Customer"] = relationship(
        back_populates="credit_sales",
        overlaps="credit_sales,user",
    )
    transaction: Mapped["Transaction"] = relationship(
        foreign_keys=[transaction_id],
        overlaps="credit_sales,customer,user",
    )
    repayments: Mapped[list["CreditRepayment"]] = relationship(
        back_populates="credit_sale",
        overlaps="user,credit_repayments",
    )


class CreditRepayment(Base):
    """
    Immediate partial payment or subsequent debt repayment linked to a CreditSale.

    The authoritative amount, payment_method, business_date, transaction_time, and
    description live on the uniquely linked Transaction row (entry_kind='credit_repayment').
    """

    __tablename__ = "credit_repayments"
    __table_args__ = (
        UniqueConstraint("transaction_id", name="uq_credit_repayments_transaction_id"),
        ForeignKeyConstraint(
            ["credit_sale_id", "user_id"],
            ["credit_sales.id", "credit_sales.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_repayments_sale_user",
        ),
        ForeignKeyConstraint(
            ["transaction_id", "user_id"],
            ["transactions.id", "transactions.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_repayments_transaction_user",
        ),
        Index("ix_credit_repayments_user_sale", "user_id", "credit_sale_id"),
        Index("ix_credit_repayments_user_status", "user_id", "status"),
        CheckConstraint("status IN ('active', 'voided')", name="ck_credit_repayments_status_valid"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    credit_sale_id: Mapped[int] = mapped_column(nullable=False)
    transaction_id: Mapped[int] = mapped_column(nullable=False)
    is_initial_payment: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )
    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default=CreditRecordStatus.ACTIVE.value,
        server_default=CreditRecordStatus.ACTIVE.value,
    )
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    void_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    user: Mapped["User"] = relationship(
        back_populates="credit_repayments",
        overlaps="credit_sale,repayments",
    )
    credit_sale: Mapped["CreditSale"] = relationship(
        back_populates="repayments",
        overlaps="credit_repayments,user",
    )
    transaction: Mapped["Transaction"] = relationship(
        foreign_keys=[transaction_id],
        overlaps="credit_sale,repayments,credit_repayments,user",
    )


class CreditIdempotencyKey(Base):
    """Owner-scoped durable idempotency record for credit-sale creation and repayments."""

    __tablename__ = "credit_idempotency_keys"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "operation",
            "idempotency_key",
            name="uq_credit_idempotency_keys_user_op_key",
        ),
        Index("ix_credit_idempotency_keys_sale_id", "credit_sale_id"),
        Index("ix_credit_idempotency_keys_repayment_id", "credit_repayment_id"),
        CheckConstraint(
            "char_length(request_hash) = 64",
            name="ck_credit_idempotency_keys_request_hash_len",
        ),
        CheckConstraint(
            "operation IN ('credit_sale_create', 'credit_repayment_create')",
            name="ck_credit_idempotency_keys_operation_valid",
        ),
        CheckConstraint(
            "(operation = 'credit_sale_create' AND credit_repayment_id IS NULL) OR "
            "(operation = 'credit_repayment_create' AND credit_sale_id IS NULL)",
            name="ck_credit_idempotency_keys_target_consistency",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    operation: Mapped[str] = mapped_column(String(30), nullable=False)
    idempotency_key: Mapped[uuid.UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    credit_sale_id: Mapped[int | None] = mapped_column(
        ForeignKey("credit_sales.id", ondelete="SET NULL"),
        nullable=True,
    )
    credit_repayment_id: Mapped[int | None] = mapped_column(
        ForeignKey("credit_repayments.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )

    user: Mapped["User"] = relationship(back_populates="credit_idempotency_keys")
    credit_sale: Mapped["CreditSale | None"] = relationship(foreign_keys=[credit_sale_id])
    credit_repayment: Mapped["CreditRepayment | None"] = relationship(
        foreign_keys=[credit_repayment_id]
    )

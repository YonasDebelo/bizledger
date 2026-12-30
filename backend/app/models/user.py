from datetime import datetime
from typing import TYPE_CHECKING
import uuid

from sqlalchemy import Boolean, CheckConstraint, DateTime, Index, String, func, text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.credit import CreditIdempotencyKey, CreditRepayment, CreditSale, Customer
    from app.models.daily_closing import DailyClosing
    from app.models.transaction import Transaction
    from app.models.transaction_idempotency import TransactionIdempotencyKey


class User(Base):
    """Store owner account. Each user owns an isolated store ledger."""

    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "(is_demo = FALSE AND demo_expires_at IS NULL AND demo_init_key IS NULL) "
            "OR (is_demo = TRUE AND demo_expires_at IS NOT NULL)",
            name="ck_users_demo_consistency",
        ),
        Index(
            "ix_users_demo_expires_at",
            "demo_expires_at",
            postgresql_where=text("is_demo = TRUE"),
        ),
        Index(
            "uq_users_demo_init_key",
            "demo_init_key",
            unique=True,
            postgresql_where=text("is_demo = TRUE AND demo_init_key IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    store_name: Mapped[str] = mapped_column(String(120), nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_demo: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    demo_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    demo_init_key: Mapped[uuid.UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        nullable=True,
    )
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

    transactions: Mapped[list["Transaction"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    daily_closings: Mapped[list["DailyClosing"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    transaction_idempotency_keys: Mapped[list["TransactionIdempotencyKey"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    customers: Mapped[list["Customer"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    credit_sales: Mapped[list["CreditSale"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    credit_repayments: Mapped[list["CreditRepayment"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    credit_idempotency_keys: Mapped[list["CreditIdempotencyKey"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )

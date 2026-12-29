from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import TYPE_CHECKING

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.user import User


class ClosingStatus(StrEnum):
    OPEN = "open"
    CLOSED = "closed"


class DailyClosing(Base):
    """Per-user, per-business-date cash reconciliation and latest-closing snapshot."""

    __tablename__ = "daily_closings"
    __table_args__ = (
        UniqueConstraint("user_id", "business_date", name="uq_daily_closings_user_date"),
        Index("ix_daily_closings_user_date", "user_id", "business_date"),
        CheckConstraint("opening_cash >= 0", name="ck_daily_closings_opening_cash_non_negative"),
        CheckConstraint(
            "counted_cash IS NULL OR counted_cash >= 0",
            name="ck_daily_closings_counted_cash_non_negative",
        ),
        CheckConstraint("status IN ('open', 'closed')", name="ck_daily_closings_status_valid"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        server_default=ClosingStatus.OPEN.value,
    )
    opening_cash: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    counted_cash: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)

    # Latest-closing snapshot fields (populated on close, replaced on re-close)
    cash_income_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    cash_expenses_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    card_income_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    card_expenses_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    mobile_money_income_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 2), nullable=True
    )
    mobile_money_expenses_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 2), nullable=True
    )
    digital_income_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    digital_expenses_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    bank_deposits_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    bank_withdrawals_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    owner_withdrawals_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 2), nullable=True
    )
    owner_contributions_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 2), nullable=True
    )
    credit_sales_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    credit_initial_cash_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    credit_initial_card_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    credit_initial_mobile_money_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    credit_repayments_cash_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    credit_repayments_card_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    credit_repayments_mobile_money_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    outstanding_credit_snapshot: Mapped[Decimal | None] = mapped_column(
        Numeric(14, 2), nullable=True
    )
    credit_snapshot_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    expected_cash_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    difference_snapshot: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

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

    user: Mapped["User"] = relationship(back_populates="daily_closings")

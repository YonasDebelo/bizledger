"""initial_schema

Revision ID: 35263de925e7
Revises: 
Create Date: 2026-12-06 08:56:03.103254

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '35263de925e7'
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create initial BizLedger tables: users, transactions, and daily_closings."""
    op.create_table(
        "users",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("full_name", sa.String(length=120), nullable=False),
        sa.Column("store_name", sa.String(length=120), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_users_email"), "users", ["email"], unique=True)

    op.create_table(
        "transactions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("business_date", sa.Date(), nullable=False),
        sa.Column("transaction_time", sa.Time(), nullable=False),
        sa.Column("type", sa.String(length=20), nullable=False),
        sa.Column("amount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("description", sa.String(length=255), nullable=False),
        sa.Column("category", sa.String(length=80), nullable=False),
        sa.Column("payment_method", sa.String(length=30), nullable=False),
        sa.Column("status", sa.String(length=20), server_default="Completed", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("amount > 0", name="ck_transactions_amount_positive"),
        sa.CheckConstraint("type IN ('income', 'expense')", name="ck_transactions_type_valid"),
        sa.CheckConstraint(
            "payment_method IN ('Cash', 'Card', 'Mobile Money')",
            name="ck_transactions_payment_method_valid",
        ),
        sa.CheckConstraint(
            "status IN ('Completed', 'Pending', 'Failed')",
            name="ck_transactions_status_valid",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_transactions_user_id"), "transactions", ["user_id"], unique=False)
    op.create_index(
        "ix_transactions_user_business_date",
        "transactions",
        ["user_id", "business_date"],
        unique=False,
    )

    op.create_table(
        "daily_closings",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("business_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=20), server_default="open", nullable=False),
        sa.Column("opening_cash", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("counted_cash", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("cash_income_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("cash_expenses_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("digital_income_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("digital_expenses_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("expected_cash_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("difference_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "opening_cash >= 0",
            name="ck_daily_closings_opening_cash_non_negative",
        ),
        sa.CheckConstraint(
            "counted_cash IS NULL OR counted_cash >= 0",
            name="ck_daily_closings_counted_cash_non_negative",
        ),
        sa.CheckConstraint("status IN ('open', 'closed')", name="ck_daily_closings_status_valid"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "business_date", name="uq_daily_closings_user_date"),
    )
    op.create_index(
        "ix_daily_closings_user_date",
        "daily_closings",
        ["user_id", "business_date"],
        unique=False,
    )


def downgrade() -> None:
    """Drop initial BizLedger tables."""
    op.drop_index("ix_daily_closings_user_date", table_name="daily_closings")
    op.drop_table("daily_closings")
    op.drop_index("ix_transactions_user_business_date", table_name="transactions")
    op.drop_index(op.f("ix_transactions_user_id"), table_name="transactions")
    op.drop_table("transactions")
    op.drop_index(op.f("ix_users_email"), table_name="users")
    op.drop_table("users")

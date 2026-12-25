"""add_transaction_idempotency_keys

Revision ID: c8f4a21d9e3b
Revises: 995040ce8c73
Create Date: 2026-12-24 21:05:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "c8f4a21d9e3b"
down_revision: Union[str, Sequence[str], None] = "995040ce8c73"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Create transaction_idempotency_keys table for durable POST /api/transactions idempotency."""
    op.create_table(
        "transaction_idempotency_keys",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("idempotency_key", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("transaction_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "char_length(request_hash) = 64",
            name="ck_transaction_idempotency_keys_request_hash_len",
        ),
        sa.ForeignKeyConstraint(["transaction_id"], ["transactions.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_transaction_idempotency_keys_user_key",
        ),
    )
    op.create_index(
        "ix_transaction_idempotency_keys_transaction_id",
        "transaction_idempotency_keys",
        ["transaction_id"],
        unique=False,
    )


def downgrade() -> None:
    """
    Drop transaction_idempotency_keys table.

    WARNING: Dropping this table permanently removes stored idempotency records and
    removes duplicate-creation protection for previously committed keyed requests.
    """
    op.drop_index(
        "ix_transaction_idempotency_keys_transaction_id",
        table_name="transaction_idempotency_keys",
    )
    op.drop_table("transaction_idempotency_keys")

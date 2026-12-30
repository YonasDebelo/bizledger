"""add_demo_workspace_markers

Revision ID: f2a3b4c5d6e7
Revises: e1f2a3b4c5d6
Create Date: 2026-12-30 01:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "f2a3b4c5d6e7"
down_revision: Union[str, Sequence[str], None] = "e1f2a3b4c5d6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add explicit demo-workspace ownership markers and partial expiry/init indexes."""
    op.add_column(
        "users",
        sa.Column(
            "is_demo",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "users",
        sa.Column("demo_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "users",
        sa.Column("demo_init_key", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_check_constraint(
        "ck_users_demo_consistency",
        "users",
        "(is_demo = FALSE AND demo_expires_at IS NULL AND demo_init_key IS NULL) "
        "OR (is_demo = TRUE AND demo_expires_at IS NOT NULL)",
    )
    op.create_index(
        "ix_users_demo_expires_at",
        "users",
        ["demo_expires_at"],
        unique=False,
        postgresql_where=sa.text("is_demo = TRUE"),
    )
    op.create_index(
        "uq_users_demo_init_key",
        "users",
        ["demo_init_key"],
        unique=True,
        postgresql_where=sa.text("is_demo = TRUE AND demo_init_key IS NOT NULL"),
    )


def downgrade() -> None:
    """Remove demo markers only when no demo workspaces exist."""
    conn = op.get_bind()
    demo_count = conn.execute(
        sa.text("SELECT COUNT(*) FROM users WHERE is_demo = TRUE")
    ).scalar_one()
    if demo_count:
        raise RuntimeError(
            "Cannot downgrade past f2a3b4c5d6e7 while demo workspace rows exist. "
            "Purge demo workspaces first."
        )

    op.drop_index("uq_users_demo_init_key", table_name="users")
    op.drop_index("ix_users_demo_expires_at", table_name="users")
    op.drop_constraint("ck_users_demo_consistency", "users", type_="check")
    op.drop_column("users", "demo_init_key")
    op.drop_column("users", "demo_expires_at")
    op.drop_column("users", "is_demo")

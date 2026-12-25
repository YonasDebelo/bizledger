"""add_cash_movement_classifications

Revision ID: d9a7b3c4e1f2
Revises: c8f4a21d9e3b
Create Date: 2026-12-25 15:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "d9a7b3c4e1f2"
down_revision: Union[str, Sequence[str], None] = "c8f4a21d9e3b"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add entry_kind classification on transactions and cash-movement snapshot fields on daily_closings."""
    op.add_column(
        "transactions",
        sa.Column(
            "entry_kind",
            sa.String(length=30),
            server_default="operating",
            nullable=False,
        ),
    )
    op.drop_constraint("ck_transactions_type_valid", "transactions", type_="check")
    op.create_check_constraint(
        "ck_transactions_type_valid",
        "transactions",
        "type IN ('income', 'expense', 'cash_in', 'cash_out')",
    )
    op.create_check_constraint(
        "ck_transactions_entry_kind_valid",
        "transactions",
        "entry_kind IN ('operating', 'bank_deposit', 'bank_withdrawal', 'owner_withdrawal', 'owner_contribution')",
    )
    op.create_check_constraint(
        "ck_transactions_classification_rules",
        "transactions",
        "(entry_kind = 'operating' AND type IN ('income', 'expense')) OR "
        "(entry_kind IN ('bank_withdrawal', 'owner_contribution') AND type = 'cash_in' AND payment_method = 'cash') OR "
        "(entry_kind IN ('bank_deposit', 'owner_withdrawal') AND type = 'cash_out' AND payment_method = 'cash')",
    )

    op.add_column(
        "daily_closings",
        sa.Column("bank_deposits_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
    )
    op.add_column(
        "daily_closings",
        sa.Column("bank_withdrawals_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
    )
    op.add_column(
        "daily_closings",
        sa.Column("owner_withdrawals_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
    )
    op.add_column(
        "daily_closings",
        sa.Column("owner_contributions_snapshot", sa.Numeric(precision=12, scale=2), nullable=True),
    )


def downgrade() -> None:
    """
    Safely revert cash-movement schema additions only if no non-operating records or
    non-zero movement snapshot history would be discarded.
    """
    bind = op.get_bind()

    non_operating_count = bind.execute(
        sa.text("SELECT COUNT(*) FROM transactions WHERE entry_kind <> 'operating'")
    ).scalar_one()
    if non_operating_count > 0:
        raise RuntimeError(
            f"Refusing downgrade: {non_operating_count} non-operating cash movement record(s) exist in "
            "'transactions' and would be lost or violate legacy constraints."
        )

    movement_snapshot_count = bind.execute(
        sa.text(
            "SELECT COUNT(*) FROM daily_closings WHERE "
            "COALESCE(bank_deposits_snapshot, 0) <> 0 OR "
            "COALESCE(bank_withdrawals_snapshot, 0) <> 0 OR "
            "COALESCE(owner_withdrawals_snapshot, 0) <> 0 OR "
            "COALESCE(owner_contributions_snapshot, 0) <> 0"
        )
    ).scalar_one()
    if movement_snapshot_count > 0:
        raise RuntimeError(
            f"Refusing downgrade: {movement_snapshot_count} daily_closings row(s) contain stored "
            "cash-movement snapshot data that would be lost."
        )

    op.drop_column("daily_closings", "owner_contributions_snapshot")
    op.drop_column("daily_closings", "owner_withdrawals_snapshot")
    op.drop_column("daily_closings", "bank_withdrawals_snapshot")
    op.drop_column("daily_closings", "bank_deposits_snapshot")

    op.drop_constraint("ck_transactions_classification_rules", "transactions", type_="check")
    op.drop_constraint("ck_transactions_entry_kind_valid", "transactions", type_="check")
    op.drop_constraint("ck_transactions_type_valid", "transactions", type_="check")
    op.create_check_constraint(
        "ck_transactions_type_valid",
        "transactions",
        "type IN ('income', 'expense')",
    )
    op.drop_column("transactions", "entry_kind")

"""normalize_payment_method_values

Revision ID: b9d75512d9f8
Revises: 35263de925e7
Create Date: 2026-12-07 00:08:47.068349

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b9d75512d9f8'
down_revision: Union[str, Sequence[str], None] = '35263de925e7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Normalize transaction payment_method constraint to lowercase API keys."""
    op.drop_constraint(
        "ck_transactions_payment_method_valid",
        "transactions",
        type_="check",
    )
    op.execute(
        """
        UPDATE transactions
        SET payment_method = CASE payment_method
            WHEN 'Cash' THEN 'cash'
            WHEN 'Card' THEN 'card'
            WHEN 'Mobile Money' THEN 'mobile_money'
            ELSE LOWER(REPLACE(payment_method, ' ', '_'))
        END
        """
    )
    op.create_check_constraint(
        "ck_transactions_payment_method_valid",
        "transactions",
        "payment_method IN ('cash', 'card', 'mobile_money')",
    )


def downgrade() -> None:
    """Restore Title Case payment_method constraint."""
    op.drop_constraint(
        "ck_transactions_payment_method_valid",
        "transactions",
        type_="check",
    )
    op.execute(
        """
        UPDATE transactions
        SET payment_method = CASE payment_method
            WHEN 'cash' THEN 'Cash'
            WHEN 'card' THEN 'Card'
            WHEN 'mobile_money' THEN 'Mobile Money'
            ELSE payment_method
        END
        """
    )
    op.create_check_constraint(
        "ck_transactions_payment_method_valid",
        "transactions",
        "payment_method IN ('Cash', 'Card', 'Mobile Money')",
    )

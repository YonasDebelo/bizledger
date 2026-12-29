"""add_customer_credit_dube

Revision ID: e1f2a3b4c5d6
Revises: d9a7b3c4e1f2
Create Date: 2026-12-29 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "e1f2a3b4c5d6"
down_revision: Union[str, Sequence[str], None] = "d9a7b3c4e1f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Add Customer Credit (Dubé) tables, ledger classifications, and closing snapshot columns."""
    # 1. Extend transactions constraints and allow NULL payment_method for credit_sale rows.
    op.create_unique_constraint(
        "uq_transactions_id_user",
        "transactions",
        ["id", "user_id"],
    )
    op.alter_column(
        "transactions",
        "payment_method",
        existing_type=sa.String(length=30),
        nullable=True,
    )
    op.drop_constraint("ck_transactions_classification_rules", "transactions", type_="check")
    op.drop_constraint("ck_transactions_entry_kind_valid", "transactions", type_="check")
    op.drop_constraint("ck_transactions_type_valid", "transactions", type_="check")
    op.drop_constraint("ck_transactions_payment_method_valid", "transactions", type_="check")
    op.drop_constraint("ck_transactions_status_valid", "transactions", type_="check")

    op.create_check_constraint(
        "ck_transactions_entry_kind_valid",
        "transactions",
        "entry_kind IN ('operating', 'bank_deposit', 'bank_withdrawal', 'owner_withdrawal', 'owner_contribution', 'credit_sale', 'credit_repayment')",
    )
    op.create_check_constraint(
        "ck_transactions_type_valid",
        "transactions",
        "type IN ('income', 'expense', 'cash_in', 'cash_out', 'collection')",
    )
    op.create_check_constraint(
        "ck_transactions_payment_method_valid",
        "transactions",
        "payment_method IS NULL OR payment_method IN ('cash', 'card', 'mobile_money')",
    )
    op.create_check_constraint(
        "ck_transactions_status_valid",
        "transactions",
        "status IN ('Completed', 'Pending', 'Failed', 'Voided')",
    )
    op.create_check_constraint(
        "ck_transactions_classification_rules",
        "transactions",
        "(entry_kind = 'operating' AND type IN ('income', 'expense') AND payment_method IN ('cash', 'card', 'mobile_money')) OR "
        "(entry_kind IN ('bank_withdrawal', 'owner_contribution') AND type = 'cash_in' AND payment_method = 'cash') OR "
        "(entry_kind IN ('bank_deposit', 'owner_withdrawal') AND type = 'cash_out' AND payment_method = 'cash') OR "
        "(entry_kind = 'credit_sale' AND type = 'income' AND payment_method IS NULL) OR "
        "(entry_kind = 'credit_repayment' AND type = 'collection' AND payment_method IN ('cash', 'card', 'mobile_money'))",
    )

    # 2. Customers table.
    op.create_table(
        "customers",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("phone", sa.String(length=40), nullable=True),
        sa.Column("notes", sa.String(length=500), nullable=True),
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
        sa.CheckConstraint("char_length(btrim(name)) > 0", name="ck_customers_name_non_blank"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_customers_id_user"),
    )
    op.create_index(op.f("ix_customers_user_id"), "customers", ["user_id"], unique=False)
    op.create_index("ix_customers_user_name", "customers", ["user_id", "name"], unique=False)

    # 3. Credit sales table.
    op.create_table(
        "credit_sales",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("customer_id", sa.Integer(), nullable=False),
        sa.Column("transaction_id", sa.Integer(), nullable=False),
        sa.Column("due_date", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=20), server_default="active", nullable=False),
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("void_reason", sa.String(length=255), nullable=True),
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
        sa.CheckConstraint("status IN ('active', 'voided')", name="ck_credit_sales_status_valid"),
        sa.ForeignKeyConstraint(
            ["customer_id", "user_id"],
            ["customers.id", "customers.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_sales_customer_user",
        ),
        sa.ForeignKeyConstraint(
            ["transaction_id", "user_id"],
            ["transactions.id", "transactions.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_sales_transaction_user",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_credit_sales_id_user"),
        sa.UniqueConstraint("transaction_id", name="uq_credit_sales_transaction_id"),
    )
    op.create_index("ix_credit_sales_user_customer", "credit_sales", ["user_id", "customer_id"], unique=False)
    op.create_index("ix_credit_sales_user_due_date", "credit_sales", ["user_id", "due_date"], unique=False)
    op.create_index("ix_credit_sales_user_status", "credit_sales", ["user_id", "status"], unique=False)

    # 4. Credit repayments table.
    op.create_table(
        "credit_repayments",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("credit_sale_id", sa.Integer(), nullable=False),
        sa.Column("transaction_id", sa.Integer(), nullable=False),
        sa.Column(
            "is_initial_payment",
            sa.Boolean(),
            server_default="false",
            nullable=False,
        ),
        sa.Column("status", sa.String(length=20), server_default="active", nullable=False),
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("void_reason", sa.String(length=255), nullable=True),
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
        sa.CheckConstraint("status IN ('active', 'voided')", name="ck_credit_repayments_status_valid"),
        sa.ForeignKeyConstraint(
            ["credit_sale_id", "user_id"],
            ["credit_sales.id", "credit_sales.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_repayments_sale_user",
        ),
        sa.ForeignKeyConstraint(
            ["transaction_id", "user_id"],
            ["transactions.id", "transactions.user_id"],
            ondelete="RESTRICT",
            name="fk_credit_repayments_transaction_user",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("transaction_id", name="uq_credit_repayments_transaction_id"),
    )
    op.create_index("ix_credit_repayments_user_sale", "credit_repayments", ["user_id", "credit_sale_id"], unique=False)
    op.create_index("ix_credit_repayments_user_status", "credit_repayments", ["user_id", "status"], unique=False)

    # 5. Credit idempotency keys table.
    op.create_table(
        "credit_idempotency_keys",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("operation", sa.String(length=30), nullable=False),
        sa.Column("idempotency_key", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("request_hash", sa.String(length=64), nullable=False),
        sa.Column("credit_sale_id", sa.Integer(), nullable=True),
        sa.Column("credit_repayment_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "char_length(request_hash) = 64",
            name="ck_credit_idempotency_keys_request_hash_len",
        ),
        sa.CheckConstraint(
            "operation IN ('credit_sale_create', 'credit_repayment_create')",
            name="ck_credit_idempotency_keys_operation_valid",
        ),
        sa.CheckConstraint(
            "(operation = 'credit_sale_create' AND credit_repayment_id IS NULL) OR "
            "(operation = 'credit_repayment_create' AND credit_sale_id IS NULL)",
            name="ck_credit_idempotency_keys_target_consistency",
        ),
        sa.ForeignKeyConstraint(["credit_repayment_id"], ["credit_repayments.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["credit_sale_id"], ["credit_sales.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "operation",
            "idempotency_key",
            name="uq_credit_idempotency_keys_user_op_key",
        ),
    )
    op.create_index("ix_credit_idempotency_keys_repayment_id", "credit_idempotency_keys", ["credit_repayment_id"], unique=False)
    op.create_index("ix_credit_idempotency_keys_sale_id", "credit_idempotency_keys", ["credit_sale_id"], unique=False)

    # 6. Additive credit snapshot columns on daily_closings (NULL for pre-RC1 historical snapshots).
    op.add_column("daily_closings", sa.Column("credit_sales_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("credit_initial_cash_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("credit_initial_card_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("credit_initial_mobile_money_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("credit_repayments_cash_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("credit_repayments_card_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("credit_repayments_mobile_money_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("outstanding_credit_snapshot", sa.Numeric(precision=14, scale=2), nullable=True))
    op.add_column("daily_closings", sa.Column("credit_snapshot_version", sa.Integer(), nullable=True))


def downgrade() -> None:
    """Safely revert customer credit additions only when no credit data would be lost."""
    bind = op.get_bind()

    credit_tx_count = bind.execute(
        sa.text(
            "SELECT COUNT(*) FROM transactions WHERE entry_kind IN ('credit_sale', 'credit_repayment') "
            "OR payment_method IS NULL OR status = 'Voided'"
        )
    ).scalar_one()
    if credit_tx_count > 0:
        raise RuntimeError(
            f"Refusing downgrade: {credit_tx_count} credit or voided transaction(s) exist."
        )

    customer_count = bind.execute(sa.text("SELECT COUNT(*) FROM customers")).scalar_one()
    if customer_count > 0:
        raise RuntimeError(
            f"Refusing downgrade: {customer_count} customer record(s) exist."
        )

    snapshot_count = bind.execute(
        sa.text("SELECT COUNT(*) FROM daily_closings WHERE credit_snapshot_version IS NOT NULL")
    ).scalar_one()
    if snapshot_count > 0:
        raise RuntimeError(
            f"Refusing downgrade: {snapshot_count} closing snapshot(s) include customer credit data."
        )

    op.drop_column("daily_closings", "credit_snapshot_version")
    op.drop_column("daily_closings", "outstanding_credit_snapshot")
    op.drop_column("daily_closings", "credit_repayments_mobile_money_snapshot")
    op.drop_column("daily_closings", "credit_repayments_card_snapshot")
    op.drop_column("daily_closings", "credit_repayments_cash_snapshot")
    op.drop_column("daily_closings", "credit_initial_mobile_money_snapshot")
    op.drop_column("daily_closings", "credit_initial_card_snapshot")
    op.drop_column("daily_closings", "credit_initial_cash_snapshot")
    op.drop_column("daily_closings", "credit_sales_snapshot")

    op.drop_index("ix_credit_idempotency_keys_sale_id", table_name="credit_idempotency_keys")
    op.drop_index("ix_credit_idempotency_keys_repayment_id", table_name="credit_idempotency_keys")
    op.drop_table("credit_idempotency_keys")

    op.drop_index("ix_credit_repayments_user_status", table_name="credit_repayments")
    op.drop_index("ix_credit_repayments_user_sale", table_name="credit_repayments")
    op.drop_table("credit_repayments")

    op.drop_index("ix_credit_sales_user_status", table_name="credit_sales")
    op.drop_index("ix_credit_sales_user_due_date", table_name="credit_sales")
    op.drop_index("ix_credit_sales_user_customer", table_name="credit_sales")
    op.drop_table("credit_sales")

    op.drop_index("ix_customers_user_name", table_name="customers")
    op.drop_index(op.f("ix_customers_user_id"), table_name="customers")
    op.drop_table("customers")

    op.drop_constraint("ck_transactions_classification_rules", "transactions", type_="check")
    op.drop_constraint("ck_transactions_status_valid", "transactions", type_="check")
    op.drop_constraint("ck_transactions_payment_method_valid", "transactions", type_="check")
    op.drop_constraint("ck_transactions_type_valid", "transactions", type_="check")
    op.drop_constraint("ck_transactions_entry_kind_valid", "transactions", type_="check")

    op.create_check_constraint(
        "ck_transactions_status_valid",
        "transactions",
        "status IN ('Completed', 'Pending', 'Failed')",
    )
    op.create_check_constraint(
        "ck_transactions_payment_method_valid",
        "transactions",
        "payment_method IN ('cash', 'card', 'mobile_money')",
    )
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
    op.alter_column(
        "transactions",
        "payment_method",
        existing_type=sa.String(length=30),
        nullable=False,
    )
    op.drop_constraint("uq_transactions_id_user", "transactions", type_="unique")

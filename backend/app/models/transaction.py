from dataclasses import dataclass
from datetime import date, datetime, time
from decimal import Decimal
from enum import StrEnum
from typing import TYPE_CHECKING

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Index, Numeric, String, Time, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.user import User


class EntryKind(StrEnum):
    OPERATING = "operating"
    BANK_DEPOSIT = "bank_deposit"
    BANK_WITHDRAWAL = "bank_withdrawal"
    OWNER_WITHDRAWAL = "owner_withdrawal"
    OWNER_CONTRIBUTION = "owner_contribution"
    CREDIT_SALE = "credit_sale"
    CREDIT_REPAYMENT = "credit_repayment"


class EntryScope(StrEnum):
    ALL = "all"
    OPERATING = "operating"
    CASH_MOVEMENT = "cash_movement"
    CREDIT = "credit"


class TransactionType(StrEnum):
    INCOME = "income"
    EXPENSE = "expense"
    CASH_IN = "cash_in"
    CASH_OUT = "cash_out"
    COLLECTION = "collection"


class PaymentMethod(StrEnum):
    CASH = "cash"
    CARD = "card"
    MOBILE_MONEY = "mobile_money"


class TransactionStatus(StrEnum):
    COMPLETED = "Completed"
    PENDING = "Pending"
    FAILED = "Failed"
    VOIDED = "Voided"


@dataclass(frozen=True)
class ClassificationRule:
    """Centralized domain rule binding an entry_kind to valid direction and payment methods."""

    entry_kind: EntryKind
    allowed_types: frozenset[TransactionType]
    derived_type: TransactionType | None
    allowed_payment_methods: frozenset[PaymentMethod]
    default_payment_method: PaymentMethod | None
    default_category: str
    is_operating: bool


CLASSIFICATION_RULES: dict[EntryKind, ClassificationRule] = {
    EntryKind.OPERATING: ClassificationRule(
        entry_kind=EntryKind.OPERATING,
        allowed_types=frozenset({TransactionType.INCOME, TransactionType.EXPENSE}),
        derived_type=None,
        allowed_payment_methods=frozenset(
            {PaymentMethod.CASH, PaymentMethod.CARD, PaymentMethod.MOBILE_MONEY}
        ),
        default_payment_method=None,
        default_category="Sales",
        is_operating=True,
    ),
    EntryKind.BANK_DEPOSIT: ClassificationRule(
        entry_kind=EntryKind.BANK_DEPOSIT,
        allowed_types=frozenset({TransactionType.CASH_OUT}),
        derived_type=TransactionType.CASH_OUT,
        allowed_payment_methods=frozenset({PaymentMethod.CASH}),
        default_payment_method=PaymentMethod.CASH,
        default_category="Cash movement",
        is_operating=False,
    ),
    EntryKind.BANK_WITHDRAWAL: ClassificationRule(
        entry_kind=EntryKind.BANK_WITHDRAWAL,
        allowed_types=frozenset({TransactionType.CASH_IN}),
        derived_type=TransactionType.CASH_IN,
        allowed_payment_methods=frozenset({PaymentMethod.CASH}),
        default_payment_method=PaymentMethod.CASH,
        default_category="Cash movement",
        is_operating=False,
    ),
    EntryKind.OWNER_WITHDRAWAL: ClassificationRule(
        entry_kind=EntryKind.OWNER_WITHDRAWAL,
        allowed_types=frozenset({TransactionType.CASH_OUT}),
        derived_type=TransactionType.CASH_OUT,
        allowed_payment_methods=frozenset({PaymentMethod.CASH}),
        default_payment_method=PaymentMethod.CASH,
        default_category="Cash movement",
        is_operating=False,
    ),
    EntryKind.OWNER_CONTRIBUTION: ClassificationRule(
        entry_kind=EntryKind.OWNER_CONTRIBUTION,
        allowed_types=frozenset({TransactionType.CASH_IN}),
        derived_type=TransactionType.CASH_IN,
        allowed_payment_methods=frozenset({PaymentMethod.CASH}),
        default_payment_method=PaymentMethod.CASH,
        default_category="Cash movement",
        is_operating=False,
    ),
    EntryKind.CREDIT_SALE: ClassificationRule(
        entry_kind=EntryKind.CREDIT_SALE,
        allowed_types=frozenset({TransactionType.INCOME}),
        derived_type=TransactionType.INCOME,
        allowed_payment_methods=frozenset(),
        default_payment_method=None,
        default_category="Sales",
        is_operating=True,
    ),
    EntryKind.CREDIT_REPAYMENT: ClassificationRule(
        entry_kind=EntryKind.CREDIT_REPAYMENT,
        allowed_types=frozenset({TransactionType.COLLECTION}),
        derived_type=TransactionType.COLLECTION,
        allowed_payment_methods=frozenset(
            {PaymentMethod.CASH, PaymentMethod.CARD, PaymentMethod.MOBILE_MONEY}
        ),
        default_payment_method=None,
        default_category="Credit repayment",
        is_operating=False,
    ),
}

CASH_MOVEMENT_KINDS: tuple[EntryKind, ...] = (
    EntryKind.BANK_DEPOSIT,
    EntryKind.BANK_WITHDRAWAL,
    EntryKind.OWNER_WITHDRAWAL,
    EntryKind.OWNER_CONTRIBUTION,
)

CREDIT_ENTRY_KINDS: tuple[EntryKind, ...] = (
    EntryKind.CREDIT_SALE,
    EntryKind.CREDIT_REPAYMENT,
)


def resolve_classification_fields(
    *,
    entry_kind: EntryKind,
    tx_type: TransactionType | None,
    payment_method: PaymentMethod | None,
    category: str | None,
) -> tuple[TransactionType, PaymentMethod | None, str]:
    """
    Validate and normalize (type, payment_method, category) for a given entry_kind using the
    centralized CLASSIFICATION_RULES mapping. Raises ValueError on contradictory combinations.
    """
    rule = CLASSIFICATION_RULES[entry_kind]

    if tx_type is None:
        if rule.derived_type is None:
            raise ValueError("Transaction type ('income' or 'expense') is required for operating entries.")
        resolved_type = rule.derived_type
    elif tx_type not in rule.allowed_types:
        allowed = ", ".join(sorted(t.value for t in rule.allowed_types))
        raise ValueError(
            f"Transaction type '{tx_type.value}' is incompatible with classification '{entry_kind.value}' "
            f"(expected: {allowed})."
        )
    else:
        resolved_type = tx_type

    if entry_kind == EntryKind.CREDIT_SALE:
        if payment_method is not None:
            raise ValueError("Credit sales cannot have a physical payment method on the receivable row.")
        resolved_method: PaymentMethod | None = None
    elif payment_method is None:
        if rule.default_payment_method is None:
            raise ValueError(f"Payment method is required for '{entry_kind.value}' entries.")
        resolved_method = rule.default_payment_method
    elif payment_method not in rule.allowed_payment_methods:
        allowed_methods = ", ".join(sorted(m.value for m in rule.allowed_payment_methods))
        raise ValueError(
            f"Payment method '{payment_method.value}' is not supported for '{entry_kind.value}' "
            f"(allowed: {allowed_methods})."
        )
    else:
        resolved_method = payment_method

    if category is None:
        resolved_category = rule.default_category
    else:
        cleaned_cat = category.strip()
        if not cleaned_cat:
            raise ValueError("Field cannot be blank")
        resolved_category = cleaned_cat

    return resolved_type, resolved_method, resolved_category


class Transaction(Base):
    """Individual store ledger entry keyed by explicit business_date."""

    __tablename__ = "transactions"
    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_transactions_id_user"),
        Index("ix_transactions_user_business_date", "user_id", "business_date"),
        CheckConstraint("amount > 0", name="ck_transactions_amount_positive"),
        CheckConstraint(
            "entry_kind IN ('operating', 'bank_deposit', 'bank_withdrawal', 'owner_withdrawal', 'owner_contribution', 'credit_sale', 'credit_repayment')",
            name="ck_transactions_entry_kind_valid",
        ),
        CheckConstraint(
            "type IN ('income', 'expense', 'cash_in', 'cash_out', 'collection')",
            name="ck_transactions_type_valid",
        ),
        CheckConstraint(
            "(entry_kind = 'operating' AND type IN ('income', 'expense') AND payment_method IN ('cash', 'card', 'mobile_money')) OR "
            "(entry_kind IN ('bank_withdrawal', 'owner_contribution') AND type = 'cash_in' AND payment_method = 'cash') OR "
            "(entry_kind IN ('bank_deposit', 'owner_withdrawal') AND type = 'cash_out' AND payment_method = 'cash') OR "
            "(entry_kind = 'credit_sale' AND type = 'income' AND payment_method IS NULL) OR "
            "(entry_kind = 'credit_repayment' AND type = 'collection' AND payment_method IN ('cash', 'card', 'mobile_money'))",
            name="ck_transactions_classification_rules",
        ),
        CheckConstraint(
            "payment_method IS NULL OR payment_method IN ('cash', 'card', 'mobile_money')",
            name="ck_transactions_payment_method_valid",
        ),
        CheckConstraint(
            "status IN ('Completed', 'Pending', 'Failed', 'Voided')",
            name="ck_transactions_status_valid",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    transaction_time: Mapped[time] = mapped_column(Time, nullable=False)
    entry_kind: Mapped[str] = mapped_column(
        String(30),
        nullable=False,
        default=EntryKind.OPERATING.value,
        server_default=EntryKind.OPERATING.value,
    )
    type: Mapped[str] = mapped_column(String(20), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    description: Mapped[str] = mapped_column(String(255), nullable=False)
    category: Mapped[str] = mapped_column(String(80), nullable=False)
    payment_method: Mapped[str | None] = mapped_column(String(30), nullable=True)
    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        server_default=TransactionStatus.COMPLETED.value,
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

    user: Mapped["User"] = relationship(back_populates="transactions")

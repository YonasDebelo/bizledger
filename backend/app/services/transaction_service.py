from dataclasses import dataclass
from datetime import date
import hashlib
import json
import uuid

from sqlalchemy import Select, func, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.transaction import (
    CASH_MOVEMENT_KINDS,
    CREDIT_ENTRY_KINDS,
    EntryKind,
    EntryScope,
    PaymentMethod,
    Transaction,
    TransactionStatus,
    TransactionType,
    resolve_classification_fields,
)
from app.models.transaction_idempotency import TransactionIdempotencyKey
from app.schemas.transaction import TransactionCreate, TransactionUpdate
from app.services.closing_service import acquire_user_day_lock, ensure_days_open


class TransactionNotFoundError(Exception):
    """Raised when a transaction does not exist or is not owned by the current user."""


class TransactionClassificationError(Exception):
    """Raised when a transaction update has an invalid or conflicting classification combination."""


class LinkedCreditTransactionError(Exception):
    """Raised when ordinary edit/delete targets a transaction linked to customer credit."""


class IdempotencyConflictError(Exception):
    """Base error raised when an Idempotency-Key conflicts with a prior request state."""


class IdempotencyPayloadMismatchError(IdempotencyConflictError):
    """Raised when an Idempotency-Key is reused with different validated request data."""


class IdempotencyDeletedTransactionError(IdempotencyConflictError):
    """Raised when replaying an Idempotency-Key whose created transaction was deleted."""


@dataclass(frozen=True)
class CreateTransactionResult:
    """Result of transaction creation indicating whether it was replayed from idempotency state."""

    transaction: Transaction
    replayed: bool = False


def compute_transaction_request_hash(payload: TransactionCreate) -> str:
    """
    Compute a deterministic SHA-256 hex digest of the validated TransactionCreate payload.

    Preserves the exact 7-field canonical representation for EntryKind.OPERATING so all
    pre-existing operating idempotency keys remain bit-for-bit compatible, while including
    entry_kind for non-operating physical cash movements.
    """
    canonical = {
        "amount": f"{payload.amount:.2f}",
        "business_date": payload.business_date.isoformat(),
        "category": payload.category,
        "description": payload.description,
        "payment_method": payload.payment_method.value,
        "transaction_time": payload.transaction_time.isoformat(timespec="microseconds"),
        "type": payload.type.value,
    }
    if payload.entry_kind != EntryKind.OPERATING:
        canonical["entry_kind"] = payload.entry_kind.value
    encoded = json.dumps(
        canonical,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _is_idempotency_unique_violation(exc: IntegrityError) -> bool:
    orig = getattr(exc, "orig", None)
    sqlstate = getattr(orig, "sqlstate", None)
    diag = getattr(orig, "diag", None)
    constraint_name = getattr(diag, "constraint_name", None)
    return sqlstate == "23505" and constraint_name == "uq_transaction_idempotency_keys_user_key"


def _resolve_existing_idempotency_record(
    db: Session,
    *,
    user_id: int,
    existing_key: TransactionIdempotencyKey,
    request_hash: str,
) -> CreateTransactionResult:
    if existing_key.request_hash != request_hash:
        db.rollback()
        raise IdempotencyPayloadMismatchError(
            "Idempotency-Key has already been used with a different transaction payload."
        )

    if existing_key.transaction_id is None:
        db.rollback()
        raise IdempotencyDeletedTransactionError(
            "The transaction created with this Idempotency-Key has already been deleted."
        )

    existing_tx = db.scalar(
        _scoped_query(user_id).where(Transaction.id == existing_key.transaction_id)
    )
    if existing_tx is None:
        db.rollback()
        raise IdempotencyDeletedTransactionError(
            "The transaction created with this Idempotency-Key has already been deleted."
        )

    db.expunge(existing_tx)
    db.rollback()
    return CreateTransactionResult(transaction=existing_tx, replayed=True)


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _scoped_query(user_id: int) -> Select[tuple[Transaction]]:
    return select(Transaction).where(Transaction.user_id == user_id)


def build_filtered_transactions_query(
    *,
    user_id: int,
    business_date: date | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    search: str | None = None,
    entry_scope: EntryScope = EntryScope.ALL,
    entry_kind: EntryKind | None = None,
    tx_type: TransactionType | None = None,
    payment_method: PaymentMethod | None = None,
    digital_only: bool = False,
    include_voided: bool = True,
) -> Select[tuple[Transaction]]:
    """Build an owner-scoped SQLAlchemy query shared by paginated listing and CSV export."""
    stmt = _scoped_query(user_id)

    if business_date is not None:
        stmt = stmt.where(Transaction.business_date == business_date)
    else:
        if start_date is not None:
            stmt = stmt.where(Transaction.business_date >= start_date)
        if end_date is not None:
            stmt = stmt.where(Transaction.business_date <= end_date)

    if not include_voided:
        stmt = stmt.where(Transaction.status != TransactionStatus.VOIDED.value)

    if entry_scope == EntryScope.OPERATING:
        stmt = stmt.where(
            Transaction.entry_kind.in_([EntryKind.OPERATING.value, EntryKind.CREDIT_SALE.value])
        )
    elif entry_scope == EntryScope.CASH_MOVEMENT:
        stmt = stmt.where(
            Transaction.entry_kind.in_([kind.value for kind in CASH_MOVEMENT_KINDS])
        )
    elif entry_scope == EntryScope.CREDIT:
        stmt = stmt.where(
            Transaction.entry_kind.in_([kind.value for kind in CREDIT_ENTRY_KINDS])
        )

    if entry_kind is not None:
        stmt = stmt.where(Transaction.entry_kind == entry_kind.value)

    if tx_type is not None:
        stmt = stmt.where(Transaction.type == tx_type.value)

    if payment_method is not None:
        stmt = stmt.where(Transaction.payment_method == payment_method.value)
    elif digital_only:
        stmt = stmt.where(
            Transaction.payment_method.in_(
                [PaymentMethod.CARD.value, PaymentMethod.MOBILE_MONEY.value]
            )
        )

    if search is not None and search.strip():
        escaped = _escape_like(search.strip())
        pattern = f"%{escaped}%"
        stmt = stmt.where(
            or_(
                Transaction.description.ilike(pattern, escape="\\"),
                Transaction.category.ilike(pattern, escape="\\"),
            )
        )

    return stmt


def list_transactions(
    db: Session,
    *,
    user_id: int,
    business_date: date | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    search: str | None = None,
    entry_scope: EntryScope = EntryScope.ALL,
    entry_kind: EntryKind | None = None,
    tx_type: TransactionType | None = None,
    payment_method: PaymentMethod | None = None,
    digital_only: bool = False,
    include_voided: bool = True,
    page: int = 1,
    page_size: int = 8,
) -> tuple[list[Transaction], int]:
    """Return paginated transactions and total count strictly scoped to user_id."""
    stmt = build_filtered_transactions_query(
        user_id=user_id,
        business_date=business_date,
        start_date=start_date,
        end_date=end_date,
        search=search,
        entry_scope=entry_scope,
        entry_kind=entry_kind,
        tx_type=tx_type,
        payment_method=payment_method,
        digital_only=digital_only,
        include_voided=include_voided,
    )

    count_stmt = select(func.count()).select_from(stmt.subquery())
    total = db.scalar(count_stmt) or 0

    ordered_stmt = (
        stmt.order_by(
            Transaction.business_date.desc(),
            Transaction.transaction_time.desc(),
            Transaction.id.desc(),
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    items = list(db.scalars(ordered_stmt).all())
    return items, total


def get_transaction(db: Session, *, user_id: int, transaction_id: int) -> Transaction:
    """Fetch a single transaction owned by user_id or raise TransactionNotFoundError."""
    tx = db.scalar(
        _scoped_query(user_id).where(Transaction.id == transaction_id)
    )
    if tx is None:
        raise TransactionNotFoundError("Transaction not found.")
    return tx


def create_transaction_with_idempotency(
    db: Session,
    *,
    user_id: int,
    payload: TransactionCreate,
    idempotency_key: uuid.UUID | None = None,
) -> CreateTransactionResult:
    """
    Persist a new ledger transaction owned exclusively by user_id, with optional
    durable owner-scoped idempotency protection.
    """
    if payload.entry_kind in CREDIT_ENTRY_KINDS:
        raise TransactionClassificationError(
            "Credit sales and repayments must be created through the Customer credit workflow."
        )

    if idempotency_key is None:
        try:
            ensure_days_open(db, user_id=user_id, business_dates=[payload.business_date])
            tx = Transaction(
                user_id=user_id,
                business_date=payload.business_date,
                transaction_time=payload.transaction_time,
                entry_kind=payload.entry_kind.value,
                type=payload.type.value,
                amount=payload.amount,
                description=payload.description,
                category=payload.category,
                payment_method=payload.payment_method.value,
                status=TransactionStatus.COMPLETED.value,
            )
            db.add(tx)
            db.commit()
        except BaseException:
            db.rollback()
            raise
        db.refresh(tx)
        return CreateTransactionResult(transaction=tx, replayed=False)

    request_hash = compute_transaction_request_hash(payload)

    try:
        acquire_user_day_lock(db, user_id=user_id, business_dates=[])
        existing_key = db.scalar(
            select(TransactionIdempotencyKey).where(
                TransactionIdempotencyKey.user_id == user_id,
                TransactionIdempotencyKey.idempotency_key == idempotency_key,
            )
        )
        if existing_key is not None:
            return _resolve_existing_idempotency_record(
                db,
                user_id=user_id,
                existing_key=existing_key,
                request_hash=request_hash,
            )

        ensure_days_open(db, user_id=user_id, business_dates=[payload.business_date])
        tx = Transaction(
            user_id=user_id,
            business_date=payload.business_date,
            transaction_time=payload.transaction_time,
            entry_kind=payload.entry_kind.value,
            type=payload.type.value,
            amount=payload.amount,
            description=payload.description,
            category=payload.category,
            payment_method=payload.payment_method.value,
            status=TransactionStatus.COMPLETED.value,
        )
        db.add(tx)
        db.flush()

        key_record = TransactionIdempotencyKey(
            user_id=user_id,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            transaction_id=tx.id,
        )
        db.add(key_record)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if _is_idempotency_unique_violation(exc):
            try:
                acquire_user_day_lock(db, user_id=user_id, business_dates=[])
                existing_key = db.scalar(
                    select(TransactionIdempotencyKey).where(
                        TransactionIdempotencyKey.user_id == user_id,
                        TransactionIdempotencyKey.idempotency_key == idempotency_key,
                    )
                )
                if existing_key is not None:
                    return _resolve_existing_idempotency_record(
                        db,
                        user_id=user_id,
                        existing_key=existing_key,
                        request_hash=request_hash,
                    )
            except BaseException:
                db.rollback()
                raise
        raise
    except BaseException:
        db.rollback()
        raise

    db.refresh(tx)
    return CreateTransactionResult(transaction=tx, replayed=False)


def create_transaction(
    db: Session,
    *,
    user_id: int,
    payload: TransactionCreate,
) -> Transaction:
    """Persist a new ledger transaction owned exclusively by user_id."""
    return create_transaction_with_idempotency(
        db,
        user_id=user_id,
        payload=payload,
        idempotency_key=None,
    ).transaction


def update_transaction(
    db: Session,
    *,
    user_id: int,
    transaction_id: int,
    payload: TransactionUpdate,
) -> Transaction:
    """Update an existing transaction owned by user_id while both dates remain open."""
    acquire_user_day_lock(db, user_id=user_id, business_dates=[])
    tx = get_transaction(db, user_id=user_id, transaction_id=transaction_id)
    ensure_days_open(
        db,
        user_id=user_id,
        business_dates=[tx.business_date, payload.business_date],
    )
    tx = db.scalar(
        _scoped_query(user_id).where(Transaction.id == transaction_id).with_for_update()
    )
    if tx is None:
        raise TransactionNotFoundError("Transaction not found.")

    if tx.entry_kind in {kind.value for kind in CREDIT_ENTRY_KINDS}:
        db.rollback()
        raise LinkedCreditTransactionError(
            "Credit sales and repayments cannot be edited here. Use Customer credit to make safe corrections."
        )

    target_entry_kind = (
        payload.entry_kind if payload.entry_kind is not None else EntryKind(tx.entry_kind)
    )
    if target_entry_kind in CREDIT_ENTRY_KINDS:
        db.rollback()
        raise TransactionClassificationError(
            "Ordinary transactions cannot be reclassified into credit records."
        )
    if payload.category is not None:
        effective_category = payload.category
    elif target_entry_kind == EntryKind(tx.entry_kind):
        effective_category = tx.category
    else:
        effective_category = None

    try:
        resolved_type, resolved_method, resolved_category = resolve_classification_fields(
            entry_kind=target_entry_kind,
            tx_type=payload.type,
            payment_method=payload.payment_method,
            category=effective_category,
        )
    except ValueError as exc:
        db.rollback()
        raise TransactionClassificationError(str(exc)) from exc

    tx.entry_kind = target_entry_kind.value
    tx.type = resolved_type.value
    tx.description = payload.description
    tx.category = resolved_category
    tx.amount = payload.amount
    tx.payment_method = resolved_method.value
    tx.business_date = payload.business_date
    tx.transaction_time = payload.transaction_time
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    db.refresh(tx)
    return tx


def delete_transaction(db: Session, *, user_id: int, transaction_id: int) -> None:
    """Delete a transaction owned by user_id while its business date remains open."""
    acquire_user_day_lock(db, user_id=user_id, business_dates=[])
    tx = get_transaction(db, user_id=user_id, transaction_id=transaction_id)
    ensure_days_open(db, user_id=user_id, business_dates=[tx.business_date])
    tx = db.scalar(
        _scoped_query(user_id).where(Transaction.id == transaction_id).with_for_update()
    )
    if tx is None:
        raise TransactionNotFoundError("Transaction not found.")

    if tx.entry_kind in {kind.value for kind in CREDIT_ENTRY_KINDS}:
        db.rollback()
        raise LinkedCreditTransactionError(
            "Credit sales and repayments cannot be deleted directly. Reverse them from Customer credit to preserve history."
        )

    db.delete(tx)
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise

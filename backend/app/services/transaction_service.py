from datetime import date

from sqlalchemy import Select, func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.transaction import PaymentMethod, Transaction, TransactionStatus, TransactionType
from app.schemas.transaction import TransactionCreate, TransactionUpdate
from app.services.closing_service import acquire_user_day_lock, ensure_days_open


class TransactionNotFoundError(Exception):
    """Raised when a transaction does not exist or is not owned by the current user."""


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _scoped_query(user_id: int) -> Select[tuple[Transaction]]:
    return select(Transaction).where(Transaction.user_id == user_id)


def list_transactions(
    db: Session,
    *,
    user_id: int,
    business_date: date | None = None,
    search: str | None = None,
    tx_type: TransactionType | None = None,
    payment_method: PaymentMethod | None = None,
    digital_only: bool = False,
    page: int = 1,
    page_size: int = 8,
) -> tuple[list[Transaction], int]:
    """Return paginated transactions and total count strictly scoped to user_id."""
    stmt = _scoped_query(user_id)

    if business_date is not None:
        stmt = stmt.where(Transaction.business_date == business_date)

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


def create_transaction(
    db: Session,
    *,
    user_id: int,
    payload: TransactionCreate,
) -> Transaction:
    """Persist a new ledger transaction owned exclusively by user_id."""
    ensure_days_open(db, user_id=user_id, business_dates=[payload.business_date])

    tx = Transaction(
        user_id=user_id,
        business_date=payload.business_date,
        transaction_time=payload.transaction_time,
        type=payload.type.value,
        amount=payload.amount,
        description=payload.description,
        category=payload.category,
        payment_method=payload.payment_method.value,
        status=TransactionStatus.COMPLETED.value,
    )
    db.add(tx)
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    db.refresh(tx)
    return tx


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

    tx.type = payload.type.value
    tx.description = payload.description
    tx.category = payload.category
    tx.amount = payload.amount
    tx.payment_method = payload.payment_method.value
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

    db.delete(tx)
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise

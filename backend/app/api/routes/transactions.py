from datetime import date
import re
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_current_user_for_mutation
from app.core.database import get_db
from app.models.transaction import EntryKind, EntryScope, PaymentMethod, TransactionType
from app.models.user import User
from app.schemas.transaction import (
    TransactionCreate,
    TransactionListResponse,
    TransactionResponse,
    TransactionUpdate,
)
from app.services.closing_service import BusinessDayClosedError
from app.services.ledger_service import build_transaction_credit_metadata
from app.services.transaction_service import (
    IdempotencyConflictError,
    IdempotencyDeletedTransactionError,
    IdempotencyPayloadMismatchError,
    LinkedCreditTransactionError,
    TransactionClassificationError,
    TransactionNotFoundError,
    create_transaction_with_idempotency,
    delete_transaction,
    get_transaction,
    list_transactions,
    update_transaction,
)

router = APIRouter(prefix="/api/transactions", tags=["transactions"])

_UUIDV4_REGEX = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
)


def parse_idempotency_key(request: Request) -> uuid.UUID | None:
    """Parse and validate an optional UUIDv4 Idempotency-Key HTTP request header."""
    raw_values = request.headers.getlist("idempotency-key")
    if not raw_values:
        return None
    if len(raw_values) > 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Repeated Idempotency-Key header is not allowed.",
        )
    raw_key = raw_values[0].strip()
    if not raw_key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header cannot be empty.",
        )
    if not _UUIDV4_REGEX.fullmatch(raw_key):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header must be a valid UUIDv4.",
        )
    try:
        parsed = uuid.UUID(raw_key)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header must be a valid UUIDv4.",
        ) from exc
    if parsed.version != 4 or parsed.variant != uuid.RFC_4122:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header must be a valid UUIDv4.",
        )
    return parsed


def _serialize_transaction_with_credit(tx, meta_map: dict) -> TransactionResponse:
    base = TransactionResponse.model_validate(tx)
    meta = meta_map.get(tx.id)
    if not meta:
        return base
    return base.model_copy(update=meta)


@router.get("", response_model=TransactionListResponse)
def list_user_transactions(
    business_date: date | None = Query(default=None),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    search: str | None = Query(default=None, max_length=120),
    entry_scope: EntryScope = Query(default=EntryScope.ALL),
    entry_kind: EntryKind | None = Query(default=None),
    type: TransactionType | None = Query(default=None),
    payment_method: PaymentMethod | None = Query(default=None),
    digital_only: bool = Query(default=False),
    include_voided: bool = Query(default=True),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=8, ge=1, le=50),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TransactionListResponse:
    """List paginated transactions owned by the authenticated user."""
    items, total = list_transactions(
        db,
        user_id=current_user.id,
        business_date=business_date,
        start_date=start_date,
        end_date=end_date,
        search=search,
        entry_scope=entry_scope,
        entry_kind=entry_kind,
        tx_type=type,
        payment_method=payment_method,
        digital_only=digital_only,
        include_voided=include_voided,
        page=page,
        page_size=page_size,
    )
    meta_map = build_transaction_credit_metadata(db, user_id=current_user.id, transactions=items)
    return TransactionListResponse.build(
        items=[_serialize_transaction_with_credit(item, meta_map) for item in items],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/{transaction_id}", response_model=TransactionResponse)
def get_user_transaction(
    transaction_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TransactionResponse:
    """Fetch details for a single transaction owned by the authenticated user."""
    try:
        tx = get_transaction(db, user_id=current_user.id, transaction_id=transaction_id)
    except TransactionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    meta_map = build_transaction_credit_metadata(db, user_id=current_user.id, transactions=[tx])
    return _serialize_transaction_with_credit(tx, meta_map)


def _conflict_response(exc: Exception) -> JSONResponse:
    """Build a backward-compatible 409 Conflict JSON body with a machine-readable error code."""
    if isinstance(exc, IdempotencyPayloadMismatchError):
        code = "IDEMPOTENCY_PAYLOAD_MISMATCH"
    elif isinstance(exc, IdempotencyDeletedTransactionError):
        code = "IDEMPOTENCY_TRANSACTION_DELETED"
    elif isinstance(exc, LinkedCreditTransactionError):
        code = "LINKED_CREDIT_TRANSACTION"
    elif isinstance(exc, BusinessDayClosedError):
        code = "BUSINESS_DAY_CLOSED"
    else:
        code = "CONFLICT"
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={"detail": str(exc), "code": code},
    )


@router.post("", response_model=TransactionResponse, status_code=status.HTTP_201_CREATED)
def create_user_transaction(
    payload: TransactionCreate,
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> TransactionResponse:
    """Create a new transaction owned by the authenticated user with optional idempotency."""
    idempotency_key = parse_idempotency_key(request)
    try:
        result = create_transaction_with_idempotency(
            db,
            user_id=current_user.id,
            payload=payload,
            idempotency_key=idempotency_key,
        )
    except TransactionClassificationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc
    except (BusinessDayClosedError, IdempotencyConflictError) as exc:
        return _conflict_response(exc)

    if result.replayed:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotency-Replayed"] = "true"
    else:
        response.status_code = status.HTTP_201_CREATED
    return TransactionResponse.model_validate(result.transaction)


@router.put("/{transaction_id}", response_model=TransactionResponse)
def update_user_transaction(
    transaction_id: int,
    payload: TransactionUpdate,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> TransactionResponse:
    """Update an existing transaction owned by the authenticated user."""
    try:
        tx = update_transaction(
            db,
            user_id=current_user.id,
            transaction_id=transaction_id,
            payload=payload,
        )
    except TransactionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except TransactionClassificationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc
    except (BusinessDayClosedError, LinkedCreditTransactionError) as exc:
        return _conflict_response(exc)
    return TransactionResponse.model_validate(tx)


@router.delete("/{transaction_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_user_transaction(
    transaction_id: int,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> Response:
    """Delete an existing transaction owned by the authenticated user."""
    try:
        delete_transaction(
            db,
            user_id=current_user.id,
            transaction_id=transaction_id,
        )
    except TransactionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except (BusinessDayClosedError, LinkedCreditTransactionError) as exc:
        return _conflict_response(exc)
    return Response(status_code=status.HTTP_204_NO_CONTENT)

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_current_user_for_mutation
from app.core.database import get_db
from app.models.transaction import PaymentMethod, TransactionType
from app.models.user import User
from app.schemas.transaction import (
    TransactionCreate,
    TransactionListResponse,
    TransactionResponse,
    TransactionUpdate,
)
from app.services.closing_service import BusinessDayClosedError
from app.services.transaction_service import (
    TransactionNotFoundError,
    create_transaction,
    delete_transaction,
    get_transaction,
    list_transactions,
    update_transaction,
)

router = APIRouter(prefix="/api/transactions", tags=["transactions"])


@router.get("", response_model=TransactionListResponse)
def list_user_transactions(
    business_date: date | None = Query(default=None),
    search: str | None = Query(default=None, max_length=120),
    type: TransactionType | None = Query(default=None),
    payment_method: PaymentMethod | None = Query(default=None),
    digital_only: bool = Query(default=False),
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
        search=search,
        tx_type=type,
        payment_method=payment_method,
        digital_only=digital_only,
        page=page,
        page_size=page_size,
    )
    return TransactionListResponse.build(
        items=[TransactionResponse.model_validate(item) for item in items],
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
    return TransactionResponse.model_validate(tx)


@router.post("", response_model=TransactionResponse, status_code=status.HTTP_201_CREATED)
def create_user_transaction(
    payload: TransactionCreate,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> TransactionResponse:
    """Create a new transaction owned by the authenticated user."""
    try:
        tx = create_transaction(db, user_id=current_user.id, payload=payload)
    except BusinessDayClosedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return TransactionResponse.model_validate(tx)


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
    except BusinessDayClosedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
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
    except BusinessDayClosedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)

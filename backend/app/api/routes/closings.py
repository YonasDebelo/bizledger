from datetime import date

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_current_user_for_mutation
from app.core.database import get_db
from app.models.user import User
from app.schemas.closing import (
    CloseDayRequest,
    CountedCashUpdate,
    DailyClosingResponse,
    OpeningCashUpdate,
)
from app.services.closing_service import (
    BusinessDayClosedError,
    BusinessDayNotClosedError,
    OpeningCashRequiredError,
    close_business_day,
    get_daily_closing,
    reopen_business_day,
    update_counted_cash,
    update_opening_cash,
)

router = APIRouter(prefix="/api/closings", tags=["closings"])


@router.get("/{business_date}", response_model=DailyClosingResponse)
def read_daily_closing(
    business_date: date,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DailyClosingResponse:
    """Return closing snapshot (if closed) or live cash reconciliation state (if open)."""
    return get_daily_closing(
        db,
        user_id=current_user.id,
        business_date=business_date,
    )


@router.put("/{business_date}/opening-cash", response_model=DailyClosingResponse)
def set_opening_cash(
    business_date: date,
    payload: OpeningCashUpdate,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> DailyClosingResponse:
    """Set or update opening cash while the business day is open."""
    try:
        return update_opening_cash(
            db,
            user_id=current_user.id,
            business_date=business_date,
            opening_cash=payload.opening_cash,
        )
    except BusinessDayClosedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc


@router.put("/{business_date}/counted-cash", response_model=DailyClosingResponse)
def set_counted_cash(
    business_date: date,
    payload: CountedCashUpdate,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> DailyClosingResponse:
    """Save counted physical cash draft while the business day is open."""
    try:
        return update_counted_cash(
            db,
            user_id=current_user.id,
            business_date=business_date,
            counted_cash=payload.counted_cash,
            opening_cash=payload.opening_cash,
        )
    except BusinessDayClosedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except OpeningCashRequiredError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


@router.post("/{business_date}/close", response_model=DailyClosingResponse)
def close_day(
    business_date: date,
    payload: CloseDayRequest,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> DailyClosingResponse:
    """Atomically compute and store the closing snapshot and lock the business day."""
    try:
        return close_business_day(
            db,
            user_id=current_user.id,
            business_date=business_date,
            counted_cash=payload.counted_cash,
            opening_cash=payload.opening_cash,
        )
    except BusinessDayClosedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except OpeningCashRequiredError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc


@router.post("/{business_date}/reopen", response_model=DailyClosingResponse)
def reopen_day(
    business_date: date,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> DailyClosingResponse:
    """Explicitly reopen a closed business day to allow corrections."""
    try:
        return reopen_business_day(
            db,
            user_id=current_user.id,
            business_date=business_date,
        )
    except BusinessDayNotClosedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc

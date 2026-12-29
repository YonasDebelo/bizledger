from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.user import User
from app.schemas.analytics import PerformanceAnalyticsResponse
from app.services.analytics_service import get_performance_analytics

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("/performance", response_model=PerformanceAnalyticsResponse)
def read_performance_analytics(
    business_date: date = Query(..., alias="date"),
    range_days: int = Query(default=7, alias="range"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PerformanceAnalyticsResponse:
    """Return server-aggregated historical performance and comparison metrics for the owner."""
    if range_days not in (7, 30):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Range must be 7 or 30.",
        )
    return get_performance_analytics(
        db,
        user_id=current_user.id,
        selected_date=business_date,
        range_days=range_days,
    )

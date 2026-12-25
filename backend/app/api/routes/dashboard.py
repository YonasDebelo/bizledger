from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.user import User
from app.schemas.dashboard import DashboardSummaryResponse
from app.schemas.transaction import TransactionResponse
from app.services.ledger_service import calculate_daily_summary, get_recent_transactions

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("", response_model=DashboardSummaryResponse)
def get_dashboard(
    business_date: date = Query(..., alias="date"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DashboardSummaryResponse:
    """Return authoritative daily financial totals and recent transactions for the user and date."""
    summary = calculate_daily_summary(
        db,
        user_id=current_user.id,
        business_date=business_date,
    )
    recent = get_recent_transactions(
        db,
        user_id=current_user.id,
        business_date=business_date,
        limit=5,
    )
    return DashboardSummaryResponse(
        business_date=summary.business_date,
        total_income=summary.total_income,
        total_expenses=summary.total_expenses,
        net_movement=summary.net_movement,
        cash_income=summary.cash_income,
        cash_expenses=summary.cash_expenses,
        card_income=summary.card_income,
        card_expenses=summary.card_expenses,
        mobile_money_income=summary.mobile_money_income,
        mobile_money_expenses=summary.mobile_money_expenses,
        bank_deposits=summary.bank_deposits,
        bank_withdrawals=summary.bank_withdrawals,
        owner_withdrawals=summary.owner_withdrawals,
        owner_contributions=summary.owner_contributions,
        net_cash_movements=summary.net_cash_movements,
        net_drawer_movement=summary.net_drawer_movement,
        transaction_count=summary.transaction_count,
        recent_transactions=[TransactionResponse.model_validate(tx) for tx in recent],
    )

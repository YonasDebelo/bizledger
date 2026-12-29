from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.user import User
from app.schemas.dashboard import DashboardSummaryResponse
from app.schemas.transaction import TransactionResponse
from app.services.ledger_service import (
    build_transaction_credit_metadata,
    calculate_daily_summary,
    calculate_outstanding_credit,
    calculate_overdue_credit_metrics,
    get_recent_transactions,
)

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("", response_model=DashboardSummaryResponse)
def get_dashboard(
    business_date: date = Query(..., alias="date"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DashboardSummaryResponse:
    """Return authoritative daily financial totals, credit KPIs, and recent transactions."""
    summary = calculate_daily_summary(
        db,
        user_id=current_user.id,
        business_date=business_date,
    )
    outstanding_as_of = calculate_outstanding_credit(
        db,
        user_id=current_user.id,
        as_of_date=business_date,
    )
    outstanding_current = calculate_outstanding_credit(
        db,
        user_id=current_user.id,
        as_of_date=None,
    )
    overdue_amount, overdue_customer_count = calculate_overdue_credit_metrics(
        db,
        user_id=current_user.id,
        as_of_date=business_date,
    )
    recent = get_recent_transactions(
        db,
        user_id=current_user.id,
        business_date=business_date,
        limit=5,
    )
    meta_map = build_transaction_credit_metadata(db, user_id=current_user.id, transactions=recent)
    recent_responses = [
        TransactionResponse.model_validate(tx).model_copy(update=meta_map[tx.id])
        if tx.id in meta_map
        else TransactionResponse.model_validate(tx)
        for tx in recent
    ]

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
        credit_sales_total=summary.credit_sales_total,
        credit_initial_cash=summary.credit_initial_cash,
        credit_initial_card=summary.credit_initial_card,
        credit_initial_mobile_money=summary.credit_initial_mobile_money,
        credit_repayments_cash=summary.credit_repayments_cash,
        credit_repayments_card=summary.credit_repayments_card,
        credit_repayments_mobile_money=summary.credit_repayments_mobile_money,
        credit_repayments_total=summary.credit_repayments_total,
        new_unpaid_credit=summary.new_unpaid_credit,
        total_cash_received=summary.total_cash_received,
        total_digital_received=summary.total_digital_received,
        total_money_received=summary.total_money_received,
        outstanding_credit_as_of_date=outstanding_as_of,
        outstanding_credit_current=outstanding_current,
        overdue_credit_amount=overdue_amount,
        overdue_customer_count=overdue_customer_count,
        transaction_count=summary.transaction_count,
        recent_transactions=recent_responses,
    )

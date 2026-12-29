from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.daily_closing import ClosingStatus, DailyClosing
from app.models.transaction import Transaction
from app.models.user import User
from app.schemas.closing import DailyClosingResponse
from app.services.ledger_service import (
    ZERO,
    calculate_daily_summary,
    calculate_outstanding_credit,
    quantize_money,
)

CURRENT_CREDIT_SNAPSHOT_VERSION = 1


class BusinessDayClosedError(Exception):
    """Raised when attempting to mutate records on an already-closed business day."""


class BusinessDayNotClosedError(Exception):
    """Raised when attempting to reopen a business day that is not closed."""


class OpeningCashRequiredError(Exception):
    """Raised when opening cash has not been entered and cannot be carried forward."""


def acquire_user_day_lock(
    db: Session,
    *,
    user_id: int,
    business_dates: list[date],
) -> dict[date, DailyClosing]:
    """
    Acquire a deterministic row-level lock order to serialize per-user day mutations:
      1. Lock the User row (`SELECT ... FOR UPDATE`) to serialize first-row creation and
         prevent deadlocks across concurrent requests or date moves.
      2. Lock any existing DailyClosing rows for sorted unique `business_dates` (`FOR UPDATE`).
    """
    db.execute(select(User.id).where(User.id == user_id).with_for_update()).one()

    unique_dates = sorted(set(business_dates))
    if not unique_dates:
        return {}

    rows = list(
        db.scalars(
            select(DailyClosing)
            .where(
                DailyClosing.user_id == user_id,
                DailyClosing.business_date.in_(unique_dates),
            )
            .order_by(DailyClosing.business_date.asc())
            .with_for_update()
        ).all()
    )
    return {row.business_date: row for row in rows}


def ensure_days_open(
    db: Session,
    *,
    user_id: int,
    business_dates: list[date],
) -> dict[date, DailyClosing]:
    """Lock the user and target dates and raise BusinessDayClosedError if any date is closed."""
    locked = acquire_user_day_lock(db, user_id=user_id, business_dates=business_dates)
    for bdate in sorted(set(business_dates)):
        closing = locked.get(bdate)
        if closing is not None and closing.status == ClosingStatus.CLOSED.value:
            raise BusinessDayClosedError(
                f"Business day {bdate.isoformat()} is closed. Reopen the day before making changes."
            )
    return locked


def _interpret_difference(
    difference: Decimal | None,
) -> Literal["balanced", "overage", "shortfall"] | None:
    if difference is None:
        return None
    if difference == ZERO:
        return "balanced"
    if difference > ZERO:
        return "overage"
    return "shortfall"


def _resolve_opening_cash_state(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    existing: DailyClosing | None,
) -> tuple[
    Literal["set", "carried_forward", "first_day", "previous_day_open"],
    Decimal | None,
    date | None,
    date | None,
]:
    if existing is not None:
        return "set", quantize_money(existing.opening_cash), None, None

    latest_prior_tx_date = db.scalar(
        select(func.max(Transaction.business_date)).where(
            Transaction.user_id == user_id,
            Transaction.business_date < business_date,
        )
    )
    latest_prior_closing = db.scalar(
        select(DailyClosing)
        .where(
            DailyClosing.user_id == user_id,
            DailyClosing.business_date < business_date,
        )
        .order_by(DailyClosing.business_date.desc())
        .limit(1)
    )

    prior_candidates = [
        d
        for d in (
            latest_prior_tx_date,
            latest_prior_closing.business_date if latest_prior_closing is not None else None,
        )
        if d is not None
    ]
    if not prior_candidates:
        return "first_day", None, None, None

    most_recent_prior_date = max(prior_candidates)
    if (
        latest_prior_closing is not None
        and latest_prior_closing.business_date == most_recent_prior_date
        and latest_prior_closing.status == ClosingStatus.CLOSED.value
        and latest_prior_closing.counted_cash is not None
    ):
        return (
            "carried_forward",
            quantize_money(latest_prior_closing.counted_cash),
            latest_prior_closing.business_date,
            None,
        )

    return "previous_day_open", None, None, most_recent_prior_date


def _get_prior_closed_mismatch(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    existing: DailyClosing | None,
) -> tuple[date | None, Decimal | None, bool]:
    if existing is None:
        return None, None, False

    prior_closed = db.scalar(
        select(DailyClosing)
        .where(
            DailyClosing.user_id == user_id,
            DailyClosing.business_date < business_date,
            DailyClosing.status == ClosingStatus.CLOSED.value,
            DailyClosing.counted_cash.is_not(None),
        )
        .order_by(DailyClosing.business_date.desc())
        .limit(1)
    )
    if prior_closed is None or prior_closed.counted_cash is None:
        return None, None, False

    saved_opening = quantize_money(existing.opening_cash)
    prior_counted = quantize_money(prior_closed.counted_cash)
    if saved_opening == prior_counted:
        return None, None, False

    return prior_closed.business_date, prior_counted, True


def _build_closed_response(
    db: Session,
    *,
    user_id: int,
    closing: DailyClosing,
) -> DailyClosingResponse:
    difference = (
        quantize_money(closing.difference_snapshot)
        if closing.difference_snapshot is not None
        else None
    )
    prior_closed_date, prior_closed_counted_cash, opening_cash_mismatch = (
        _get_prior_closed_mismatch(
            db,
            user_id=user_id,
            business_date=closing.business_date,
            existing=closing,
        )
    )
    cash_income = quantize_money(closing.cash_income_snapshot)
    cash_expenses = quantize_money(closing.cash_expenses_snapshot)
    bank_deposits = quantize_money(closing.bank_deposits_snapshot)
    bank_withdrawals = quantize_money(closing.bank_withdrawals_snapshot)
    owner_withdrawals = quantize_money(closing.owner_withdrawals_snapshot)
    owner_contributions = quantize_money(closing.owner_contributions_snapshot)
    net_cash_movements = quantize_money(
        bank_withdrawals + owner_contributions - bank_deposits - owner_withdrawals
    )

    credit_metrics_available = closing.credit_snapshot_version is not None
    credit_sales_total = (
        quantize_money(closing.credit_sales_snapshot) if credit_metrics_available else ZERO
    )
    credit_initial_cash = (
        quantize_money(closing.credit_initial_cash_snapshot) if credit_metrics_available else ZERO
    )
    credit_initial_card = (
        quantize_money(closing.credit_initial_card_snapshot) if credit_metrics_available else ZERO
    )
    credit_initial_mobile_money = (
        quantize_money(closing.credit_initial_mobile_money_snapshot)
        if credit_metrics_available
        else ZERO
    )
    credit_repayments_cash = (
        quantize_money(closing.credit_repayments_cash_snapshot)
        if credit_metrics_available
        else ZERO
    )
    credit_repayments_card = (
        quantize_money(closing.credit_repayments_card_snapshot)
        if credit_metrics_available
        else ZERO
    )
    credit_repayments_mobile_money = (
        quantize_money(closing.credit_repayments_mobile_money_snapshot)
        if credit_metrics_available
        else ZERO
    )
    outstanding_credit_as_of_date = (
        quantize_money(closing.outstanding_credit_snapshot) if credit_metrics_available else ZERO
    )

    credit_initial_total = quantize_money(
        credit_initial_cash + credit_initial_card + credit_initial_mobile_money
    )
    credit_repayments_total = quantize_money(
        credit_initial_total
        + credit_repayments_cash
        + credit_repayments_card
        + credit_repayments_mobile_money
    )
    new_unpaid_credit = quantize_money(credit_sales_total - credit_initial_total)

    card_income = quantize_money(closing.card_income_snapshot)
    mobile_money_income = quantize_money(closing.mobile_money_income_snapshot)
    total_cash_received = quantize_money(
        cash_income + credit_initial_cash + credit_repayments_cash
    )
    total_digital_received = quantize_money(
        card_income
        + mobile_money_income
        + credit_initial_card
        + credit_initial_mobile_money
        + credit_repayments_card
        + credit_repayments_mobile_money
    )
    total_money_received = quantize_money(total_cash_received + total_digital_received)
    net_drawer_movement = quantize_money(
        total_cash_received - cash_expenses + net_cash_movements
    )

    return DailyClosingResponse(
        business_date=closing.business_date,
        status=ClosingStatus.CLOSED,
        opening_cash_status="set",
        prior_closed_date=prior_closed_date,
        prior_closed_counted_cash=prior_closed_counted_cash,
        opening_cash_mismatch=opening_cash_mismatch,
        opening_cash=quantize_money(closing.opening_cash),
        cash_income=cash_income,
        cash_expenses=cash_expenses,
        bank_deposits=bank_deposits,
        bank_withdrawals=bank_withdrawals,
        owner_withdrawals=owner_withdrawals,
        owner_contributions=owner_contributions,
        net_cash_movements=net_cash_movements,
        net_drawer_movement=net_drawer_movement,
        credit_sales_total=credit_sales_total,
        credit_initial_cash=credit_initial_cash,
        credit_initial_card=credit_initial_card,
        credit_initial_mobile_money=credit_initial_mobile_money,
        credit_repayments_cash=credit_repayments_cash,
        credit_repayments_card=credit_repayments_card,
        credit_repayments_mobile_money=credit_repayments_mobile_money,
        credit_repayments_total=credit_repayments_total,
        new_unpaid_credit=new_unpaid_credit,
        total_cash_received=total_cash_received,
        total_digital_received=total_digital_received,
        total_money_received=total_money_received,
        outstanding_credit_as_of_date=outstanding_credit_as_of_date,
        credit_metrics_available=credit_metrics_available,
        expected_cash=quantize_money(closing.expected_cash_snapshot),
        counted_cash=quantize_money(closing.counted_cash),
        difference=difference,
        difference_status=_interpret_difference(difference),
        card_income=card_income,
        card_expenses=quantize_money(closing.card_expenses_snapshot),
        mobile_money_income=mobile_money_income,
        mobile_money_expenses=quantize_money(closing.mobile_money_expenses_snapshot),
        digital_income=quantize_money(closing.digital_income_snapshot),
        digital_expenses=quantize_money(closing.digital_expenses_snapshot),
        closed_at=closing.closed_at,
    )


def _build_open_response(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    existing: DailyClosing | None,
) -> DailyClosingResponse:
    opening_status, opening_cash, carried_from_date, previous_open_date = (
        _resolve_opening_cash_state(
            db,
            user_id=user_id,
            business_date=business_date,
            existing=existing,
        )
    )
    summary = calculate_daily_summary(db, user_id=user_id, business_date=business_date)
    outstanding_credit_as_of_date = calculate_outstanding_credit(
        db,
        user_id=user_id,
        as_of_date=business_date,
    )

    expected_cash = (
        quantize_money(opening_cash + summary.net_drawer_movement)
        if opening_cash is not None
        else None
    )
    counted_cash = (
        quantize_money(existing.counted_cash)
        if existing is not None and existing.counted_cash is not None
        else None
    )
    difference = (
        quantize_money(counted_cash - expected_cash)
        if counted_cash is not None and expected_cash is not None
        else None
    )
    digital_income = quantize_money(summary.card_income + summary.mobile_money_income)
    digital_expenses = quantize_money(summary.card_expenses + summary.mobile_money_expenses)
    prior_closed_date, prior_closed_counted_cash, opening_cash_mismatch = (
        _get_prior_closed_mismatch(
            db,
            user_id=user_id,
            business_date=business_date,
            existing=existing,
        )
    )

    return DailyClosingResponse(
        business_date=business_date,
        status=ClosingStatus.OPEN,
        opening_cash_status=opening_status,
        carried_from_date=carried_from_date,
        previous_open_date=previous_open_date,
        prior_closed_date=prior_closed_date,
        prior_closed_counted_cash=prior_closed_counted_cash,
        opening_cash_mismatch=opening_cash_mismatch,
        opening_cash=opening_cash,
        cash_income=summary.cash_income,
        cash_expenses=summary.cash_expenses,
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
        outstanding_credit_as_of_date=outstanding_credit_as_of_date,
        credit_metrics_available=True,
        expected_cash=expected_cash,
        counted_cash=counted_cash,
        difference=difference,
        difference_status=_interpret_difference(difference),
        card_income=summary.card_income,
        card_expenses=summary.card_expenses,
        mobile_money_income=summary.mobile_money_income,
        mobile_money_expenses=summary.mobile_money_expenses,
        digital_income=digital_income,
        digital_expenses=digital_expenses,
        closed_at=None,
    )


def get_daily_closing(
    db: Session,
    *,
    user_id: int,
    business_date: date,
) -> DailyClosingResponse:
    """Return closing snapshot if closed, or live reconciliation calculations if open."""
    existing = db.scalar(
        select(DailyClosing).where(
            DailyClosing.user_id == user_id,
            DailyClosing.business_date == business_date,
        )
    )
    if existing is not None and existing.status == ClosingStatus.CLOSED.value:
        return _build_closed_response(db, user_id=user_id, closing=existing)
    return _build_open_response(
        db,
        user_id=user_id,
        business_date=business_date,
        existing=existing,
    )


def update_opening_cash(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    opening_cash: Decimal,
) -> DailyClosingResponse:
    """Set or update opening cash while the business day is open."""
    locked = ensure_days_open(db, user_id=user_id, business_dates=[business_date])
    existing = locked.get(business_date)

    normalized = quantize_money(opening_cash)
    if existing is None:
        existing = DailyClosing(
            user_id=user_id,
            business_date=business_date,
            status=ClosingStatus.OPEN.value,
            opening_cash=normalized,
        )
        db.add(existing)
    else:
        existing.opening_cash = normalized

    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    db.refresh(existing)
    return _build_open_response(
        db,
        user_id=user_id,
        business_date=business_date,
        existing=existing,
    )


def _resolve_opening_cash_for_mutation(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    existing: DailyClosing | None,
    explicit_opening_cash: Decimal | None,
) -> Decimal:
    if explicit_opening_cash is not None:
        return quantize_money(explicit_opening_cash)

    state, resolved_amount, _carried, previous_open = _resolve_opening_cash_state(
        db,
        user_id=user_id,
        business_date=business_date,
        existing=existing,
    )
    if resolved_amount is not None:
        return resolved_amount

    if state == "previous_day_open" and previous_open is not None:
        raise OpeningCashRequiredError(
            f"Previous recorded business day ({previous_open.isoformat()}) is still open. "
            "Close it first or enter an opening cash balance explicitly."
        )
    raise OpeningCashRequiredError(
        "Please enter an opening cash balance before counting or closing this business day."
    )


def update_counted_cash(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    counted_cash: Decimal,
    opening_cash: Decimal | None = None,
) -> DailyClosingResponse:
    """Save counted physical cash draft while the business day is open."""
    locked = ensure_days_open(db, user_id=user_id, business_dates=[business_date])
    existing = locked.get(business_date)

    resolved_opening = _resolve_opening_cash_for_mutation(
        db,
        user_id=user_id,
        business_date=business_date,
        existing=existing,
        explicit_opening_cash=opening_cash,
    )
    normalized_counted = quantize_money(counted_cash)

    if existing is None:
        existing = DailyClosing(
            user_id=user_id,
            business_date=business_date,
            status=ClosingStatus.OPEN.value,
            opening_cash=resolved_opening,
            counted_cash=normalized_counted,
        )
        db.add(existing)
    else:
        existing.opening_cash = resolved_opening
        existing.counted_cash = normalized_counted

    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    db.refresh(existing)
    return _build_open_response(
        db,
        user_id=user_id,
        business_date=business_date,
        existing=existing,
    )


def close_business_day(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    counted_cash: Decimal,
    opening_cash: Decimal | None = None,
) -> DailyClosingResponse:
    """Atomically compute and store the closing snapshot (including credit metrics) and lock the day."""
    locked = ensure_days_open(db, user_id=user_id, business_dates=[business_date])
    existing = locked.get(business_date)

    resolved_opening = _resolve_opening_cash_for_mutation(
        db,
        user_id=user_id,
        business_date=business_date,
        existing=existing,
        explicit_opening_cash=opening_cash,
    )

    summary = calculate_daily_summary(db, user_id=user_id, business_date=business_date)
    outstanding_as_of = calculate_outstanding_credit(
        db,
        user_id=user_id,
        as_of_date=business_date,
    )
    expected_cash = quantize_money(resolved_opening + summary.net_drawer_movement)
    normalized_counted = quantize_money(counted_cash)
    difference = quantize_money(normalized_counted - expected_cash)
    digital_income = quantize_money(summary.card_income + summary.mobile_money_income)
    digital_expenses = quantize_money(summary.card_expenses + summary.mobile_money_expenses)
    now_utc = datetime.now(UTC)

    if existing is None:
        existing = DailyClosing(
            user_id=user_id,
            business_date=business_date,
            status=ClosingStatus.CLOSED.value,
            opening_cash=resolved_opening,
            counted_cash=normalized_counted,
        )
        db.add(existing)
    else:
        existing.status = ClosingStatus.CLOSED.value
        existing.opening_cash = resolved_opening
        existing.counted_cash = normalized_counted

    existing.cash_income_snapshot = summary.cash_income
    existing.cash_expenses_snapshot = summary.cash_expenses
    existing.card_income_snapshot = summary.card_income
    existing.card_expenses_snapshot = summary.card_expenses
    existing.mobile_money_income_snapshot = summary.mobile_money_income
    existing.mobile_money_expenses_snapshot = summary.mobile_money_expenses
    existing.digital_income_snapshot = digital_income
    existing.digital_expenses_snapshot = digital_expenses
    existing.bank_deposits_snapshot = summary.bank_deposits
    existing.bank_withdrawals_snapshot = summary.bank_withdrawals
    existing.owner_withdrawals_snapshot = summary.owner_withdrawals
    existing.owner_contributions_snapshot = summary.owner_contributions
    existing.credit_sales_snapshot = summary.credit_sales_total
    existing.credit_initial_cash_snapshot = summary.credit_initial_cash
    existing.credit_initial_card_snapshot = summary.credit_initial_card
    existing.credit_initial_mobile_money_snapshot = summary.credit_initial_mobile_money
    existing.credit_repayments_cash_snapshot = summary.credit_repayments_cash
    existing.credit_repayments_card_snapshot = summary.credit_repayments_card
    existing.credit_repayments_mobile_money_snapshot = summary.credit_repayments_mobile_money
    existing.outstanding_credit_snapshot = outstanding_as_of
    existing.credit_snapshot_version = CURRENT_CREDIT_SNAPSHOT_VERSION
    existing.expected_cash_snapshot = expected_cash
    existing.difference_snapshot = difference
    existing.closed_at = now_utc

    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    db.refresh(existing)
    return _build_closed_response(db, user_id=user_id, closing=existing)


def reopen_business_day(
    db: Session,
    *,
    user_id: int,
    business_date: date,
) -> DailyClosingResponse:
    """Explicitly reopen a closed business day and clear its authoritative closing snapshot."""
    locked = acquire_user_day_lock(db, user_id=user_id, business_dates=[business_date])
    existing = locked.get(business_date)
    if existing is None or existing.status != ClosingStatus.CLOSED.value:
        raise BusinessDayNotClosedError(
            f"Business day {business_date.isoformat()} is not currently closed."
        )

    existing.status = ClosingStatus.OPEN.value
    existing.cash_income_snapshot = None
    existing.cash_expenses_snapshot = None
    existing.card_income_snapshot = None
    existing.card_expenses_snapshot = None
    existing.mobile_money_income_snapshot = None
    existing.mobile_money_expenses_snapshot = None
    existing.digital_income_snapshot = None
    existing.digital_expenses_snapshot = None
    existing.bank_deposits_snapshot = None
    existing.bank_withdrawals_snapshot = None
    existing.owner_withdrawals_snapshot = None
    existing.owner_contributions_snapshot = None
    existing.credit_sales_snapshot = None
    existing.credit_initial_cash_snapshot = None
    existing.credit_initial_card_snapshot = None
    existing.credit_initial_mobile_money_snapshot = None
    existing.credit_repayments_cash_snapshot = None
    existing.credit_repayments_card_snapshot = None
    existing.credit_repayments_mobile_money_snapshot = None
    existing.outstanding_credit_snapshot = None
    existing.credit_snapshot_version = None
    existing.expected_cash_snapshot = None
    existing.difference_snapshot = None
    existing.closed_at = None

    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    db.refresh(existing)
    return _build_open_response(
        db,
        user_id=user_id,
        business_date=business_date,
        existing=existing,
    )

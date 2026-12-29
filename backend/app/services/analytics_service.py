from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.models.credit import CreditRecordStatus, CreditRepayment, CreditSale
from app.models.daily_closing import ClosingStatus, DailyClosing
from app.models.transaction import (
    EntryKind,
    PaymentMethod,
    Transaction,
    TransactionStatus,
    TransactionType,
)
from app.schemas.analytics import (
    ComparisonBlock,
    DailyPerformancePoint,
    MetricComparison,
    PerformanceAnalyticsResponse,
    PeriodTotals,
)
from app.services.ledger_service import ZERO, calculate_outstanding_credit, quantize_money


def _build_metric_comparison(
    current: Decimal,
    baseline: Decimal | None,
    *,
    baseline_has_records: bool = True,
    insufficient_history: bool = False,
) -> MetricComparison:
    cur = quantize_money(current)
    if insufficient_history:
        return MetricComparison(
            current=cur,
            baseline=None,
            absolute_change=None,
            percentage_change=None,
            unavailable_reason="insufficient_history",
        )
    if not baseline_has_records or baseline is None:
        return MetricComparison(
            current=cur,
            baseline=None,
            absolute_change=None,
            percentage_change=None,
            unavailable_reason="missing_records",
        )
    base = quantize_money(baseline)
    abs_change = quantize_money(cur - base)
    if base == ZERO:
        return MetricComparison(
            current=cur,
            baseline=base,
            absolute_change=abs_change,
            percentage_change=None,
            unavailable_reason="zero_baseline",
        )
    if base < ZERO:
        return MetricComparison(
            current=cur,
            baseline=base,
            absolute_change=abs_change,
            percentage_change=None,
            unavailable_reason="negative_baseline",
        )
    pct = quantize_money((abs_change / base) * Decimal("100"))
    return MetricComparison(
        current=cur,
        baseline=base,
        absolute_change=abs_change,
        percentage_change=pct,
        unavailable_reason=None,
    )


def _fetch_daily_aggregates_for_dates(
    db: Session,
    *,
    user_id: int,
    dates: list[date],
    start_date: date | None = None,
    end_date: date | None = None,
) -> dict[date, dict]:
    """Fetch aggregated ledger metrics grouped by business_date in one SQL query."""
    if not dates and (start_date is None or end_date is None):
        return {}

    is_op_income = (Transaction.entry_kind == EntryKind.OPERATING.value) & (
        Transaction.type == TransactionType.INCOME.value
    )
    is_op_expense = (Transaction.entry_kind == EntryKind.OPERATING.value) & (
        Transaction.type == TransactionType.EXPENSE.value
    )
    is_credit_sale = Transaction.entry_kind == EntryKind.CREDIT_SALE.value
    is_active_repay = (
        (Transaction.entry_kind == EntryKind.CREDIT_REPAYMENT.value)
        & (CreditRepayment.status == CreditRecordStatus.ACTIVE.value)
        & (CreditSale.status == CreditRecordStatus.ACTIVE.value)
    )
    is_initial_repay = is_active_repay & CreditRepayment.is_initial_payment.is_(True)
    is_subsequent_repay = is_active_repay & CreditRepayment.is_initial_payment.is_(False)

    stmt = (
        select(
            Transaction.business_date.label("bdate"),
            func.count(Transaction.id).label("tx_count"),
            func.coalesce(func.sum(case((is_op_income, Transaction.amount), else_=ZERO)), ZERO).label(
                "ordinary_income"
            ),
            func.coalesce(
                func.sum(
                    case(
                        (is_op_income & (func.lower(Transaction.category) == "sales"), Transaction.amount),
                        else_=ZERO,
                    )
                ),
                ZERO,
            ).label("ordinary_sales"),
            func.coalesce(
                func.sum(
                    case(
                        (is_op_income & (func.lower(Transaction.category) != "sales"), Transaction.amount),
                        else_=ZERO,
                    )
                ),
                ZERO,
            ).label("other_operating_income"),
            func.coalesce(
                func.sum(
                    case(
                        (is_op_income & (Transaction.payment_method == PaymentMethod.CASH.value), Transaction.amount),
                        else_=ZERO,
                    )
                ),
                ZERO,
            ).label("cash_sales"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            is_op_income
                            & Transaction.payment_method.in_(
                                [PaymentMethod.CARD.value, PaymentMethod.MOBILE_MONEY.value]
                            ),
                            Transaction.amount,
                        ),
                        else_=ZERO,
                    )
                ),
                ZERO,
            ).label("digital_sales"),
            func.coalesce(func.sum(case((is_credit_sale, Transaction.amount), else_=ZERO)), ZERO).label(
                "credit_sales"
            ),
            func.coalesce(func.sum(case((is_op_expense, Transaction.amount), else_=ZERO)), ZERO).label(
                "operating_expenses"
            ),
            func.coalesce(func.sum(case((is_initial_repay, Transaction.amount), else_=ZERO)), ZERO).label(
                "initial_repayments"
            ),
            func.coalesce(func.sum(case((is_subsequent_repay, Transaction.amount), else_=ZERO)), ZERO).label(
                "subsequent_repayments"
            ),
            func.coalesce(func.sum(case((is_active_repay, Transaction.amount), else_=ZERO)), ZERO).label(
                "repayments_total"
            ),
        )
        .select_from(Transaction)
        .outerjoin(
            CreditRepayment,
            (CreditRepayment.transaction_id == Transaction.id)
            & (CreditRepayment.user_id == Transaction.user_id),
        )
        .outerjoin(
            CreditSale,
            (CreditSale.id == CreditRepayment.credit_sale_id)
            & (CreditSale.user_id == CreditRepayment.user_id),
        )
        .where(
            Transaction.user_id == user_id,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
    )

    if start_date is not None and end_date is not None and dates:
        stmt = stmt.where(
            Transaction.business_date.in_(dates)
            | ((Transaction.business_date >= start_date) & (Transaction.business_date <= end_date))
        )
    elif start_date is not None and end_date is not None:
        stmt = stmt.where(
            Transaction.business_date >= start_date,
            Transaction.business_date <= end_date,
        )
    else:
        stmt = stmt.where(Transaction.business_date.in_(dates))

    rows = db.execute(stmt.group_by(Transaction.business_date)).all()

    result: dict[date, dict] = {}
    for row in rows:
        ordinary_income = quantize_money(row.ordinary_income)
        credit_sales = quantize_money(row.credit_sales)
        op_income = quantize_money(ordinary_income + credit_sales)
        op_expenses = quantize_money(row.operating_expenses)
        cash_sales = quantize_money(row.cash_sales)
        digital_sales = quantize_money(row.digital_sales)
        initial_rep = quantize_money(row.initial_repayments)
        subsequent_rep = quantize_money(row.subsequent_repayments)
        repayments_total = quantize_money(row.repayments_total)
        money_received = quantize_money(cash_sales + digital_sales + repayments_total)
        new_unpaid = quantize_money(max(ZERO, credit_sales - initial_rep))
        result[row.bdate] = {
            "operating_income": op_income,
            "ordinary_sales": quantize_money(row.ordinary_sales + credit_sales),
            "other_operating_income": quantize_money(row.other_operating_income),
            "cash_sales": cash_sales,
            "digital_sales": digital_sales,
            "credit_sales": credit_sales,
            "operating_expenses": op_expenses,
            "net_movement": quantize_money(op_income - op_expenses),
            "money_received": money_received,
            "credit_issued": credit_sales,
            "new_unpaid_credit": new_unpaid,
            "repayments_received": repayments_total,
            "subsequent_repayments": subsequent_rep,
            "transaction_count": int(row.tx_count or 0),
        }
    return result


def _empty_day_metrics() -> dict:
    return {
        "operating_income": ZERO,
        "ordinary_sales": ZERO,
        "other_operating_income": ZERO,
        "cash_sales": ZERO,
        "digital_sales": ZERO,
        "credit_sales": ZERO,
        "operating_expenses": ZERO,
        "net_movement": ZERO,
        "money_received": ZERO,
        "credit_issued": ZERO,
        "new_unpaid_credit": ZERO,
        "repayments_received": ZERO,
        "subsequent_repayments": ZERO,
        "transaction_count": 0,
    }


def _compute_daily_outstanding_map(
    db: Session,
    *,
    user_id: int,
    start_date: date,
    end_date: date,
) -> dict[date, Decimal]:
    """Compute exact end-of-day outstanding customer credit for every date in [start_date, end_date]."""
    opening_balance = calculate_outstanding_credit(
        db,
        user_id=user_id,
        as_of_date=start_date - timedelta(days=1),
    )
    sales_rows = dict(
        db.execute(
            select(
                Transaction.business_date,
                func.coalesce(func.sum(Transaction.amount), ZERO),
            )
            .select_from(CreditSale)
            .join(Transaction, Transaction.id == CreditSale.transaction_id)
            .where(
                CreditSale.user_id == user_id,
                CreditSale.status == CreditRecordStatus.ACTIVE.value,
                Transaction.status == TransactionStatus.COMPLETED.value,
                Transaction.business_date >= start_date,
                Transaction.business_date <= end_date,
            )
            .group_by(Transaction.business_date)
        ).all()
    )
    repay_rows = dict(
        db.execute(
            select(
                Transaction.business_date,
                func.coalesce(func.sum(Transaction.amount), ZERO),
            )
            .select_from(CreditRepayment)
            .join(CreditSale, CreditSale.id == CreditRepayment.credit_sale_id)
            .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
            .where(
                CreditRepayment.user_id == user_id,
                CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
                CreditSale.status == CreditRecordStatus.ACTIVE.value,
                Transaction.status == TransactionStatus.COMPLETED.value,
                Transaction.business_date >= start_date,
                Transaction.business_date <= end_date,
            )
            .group_by(Transaction.business_date)
        ).all()
    )

    running = opening_balance
    result: dict[date, Decimal] = {}
    cur = start_date
    while cur <= end_date:
        day_sales = quantize_money(sales_rows.get(cur, ZERO))
        day_repaid = quantize_money(repay_rows.get(cur, ZERO))
        running = quantize_money(max(ZERO, running + day_sales - day_repaid))
        result[cur] = running
        cur += timedelta(days=1)
    return result


def _summarize_period(points: list[DailyPerformancePoint]) -> PeriodTotals:
    return PeriodTotals(
        start_date=points[0].business_date,
        end_date=points[-1].business_date,
        days_count=len(points),
        recorded_days_count=sum(1 for p in points if p.has_records),
        operating_income=quantize_money(sum((p.operating_income for p in points), ZERO)),
        ordinary_sales=quantize_money(sum((p.ordinary_sales for p in points), ZERO)),
        other_operating_income=quantize_money(sum((p.other_operating_income for p in points), ZERO)),
        cash_sales=quantize_money(sum((p.cash_sales for p in points), ZERO)),
        digital_sales=quantize_money(sum((p.digital_sales for p in points), ZERO)),
        credit_sales=quantize_money(sum((p.credit_sales for p in points), ZERO)),
        operating_expenses=quantize_money(sum((p.operating_expenses for p in points), ZERO)),
        net_movement=quantize_money(sum((p.net_movement for p in points), ZERO)),
        money_received=quantize_money(sum((p.money_received for p in points), ZERO)),
        credit_issued=quantize_money(sum((p.credit_issued for p in points), ZERO)),
        new_unpaid_credit=quantize_money(sum((p.new_unpaid_credit for p in points), ZERO)),
        repayments_received=quantize_money(sum((p.repayments_received for p in points), ZERO)),
        subsequent_repayments=quantize_money(sum((p.subsequent_repayments for p in points), ZERO)),
        outstanding_credit_end=points[-1].outstanding_credit_eod,
        transaction_count=sum(p.transaction_count for p in points),
    )


def get_performance_analytics(
    db: Session,
    *,
    user_id: int,
    selected_date: date,
    range_days: Literal[7, 30] = 7,
) -> PerformanceAnalyticsResponse:
    """
    Compute complete financial performance & comparison analytics in a handful of
    aggregated SQL queries (no N+1, no per-day HTTP requests).
    """
    start_30 = selected_date - timedelta(days=29)
    prev_day_date = selected_date - timedelta(days=1)

    # Fetch up to 7 most recent CLOSED business days strictly prior to selected_date.
    prior_closed_dates = list(
        db.scalars(
            select(DailyClosing.business_date)
            .where(
                DailyClosing.user_id == user_id,
                DailyClosing.business_date < selected_date,
                DailyClosing.status == ClosingStatus.CLOSED.value,
            )
            .order_by(DailyClosing.business_date.desc())
            .limit(7)
        ).all()
    )
    prior_closed_dates_sorted = sorted(prior_closed_dates)

    # Fetch closing statuses for the 30-day window + prior closed dates.
    closing_rows = dict(
        db.execute(
            select(DailyClosing.business_date, DailyClosing.status).where(
                DailyClosing.user_id == user_id,
                DailyClosing.business_date >= start_30,
                DailyClosing.business_date <= selected_date,
            )
        ).all()
    )

    agg_map = _fetch_daily_aggregates_for_dates(
        db,
        user_id=user_id,
        dates=prior_closed_dates_sorted,
        start_date=start_30,
        end_date=selected_date,
    )
    outstanding_map = _compute_daily_outstanding_map(
        db,
        user_id=user_id,
        start_date=start_30,
        end_date=selected_date,
    )

    def _build_point(target: date) -> DailyPerformancePoint:
        metrics = agg_map.get(target, _empty_day_metrics())
        closing_status_raw = closing_rows.get(target)
        is_closed = closing_status_raw == ClosingStatus.CLOSED.value
        has_records = bool(target in closing_rows or metrics["transaction_count"] > 0)
        return DailyPerformancePoint(
            business_date=target,
            operating_income=metrics["operating_income"],
            ordinary_sales=metrics["ordinary_sales"],
            other_operating_income=metrics["other_operating_income"],
            cash_sales=metrics["cash_sales"],
            digital_sales=metrics["digital_sales"],
            credit_sales=metrics["credit_sales"],
            operating_expenses=metrics["operating_expenses"],
            net_movement=metrics["net_movement"],
            money_received=metrics["money_received"],
            credit_issued=metrics["credit_issued"],
            new_unpaid_credit=metrics["new_unpaid_credit"],
            repayments_received=metrics["repayments_received"],
            subsequent_repayments=metrics["subsequent_repayments"],
            outstanding_credit_eod=outstanding_map.get(target, ZERO),
            transaction_count=metrics["transaction_count"],
            closing_status="closed" if is_closed else "open",
            is_provisional=not is_closed,
            has_records=has_records,
        )

    points_30: list[DailyPerformancePoint] = []
    cur = start_30
    while cur <= selected_date:
        points_30.append(_build_point(cur))
        cur += timedelta(days=1)

    points_7 = points_30[-7:]
    selected_point = points_30[-1]
    prev_point = points_30[-2]

    # Previous calendar day comparison
    vs_prev_day = ComparisonBlock(
        baseline_label="previous_calendar_day",
        sample_size=1 if prev_point.has_records else 0,
        included_dates=[prev_day_date] if prev_point.has_records else [],
        baseline_has_records=prev_point.has_records,
        is_provisional=selected_point.is_provisional,
        operating_income=_build_metric_comparison(
            selected_point.operating_income,
            prev_point.operating_income,
            baseline_has_records=prev_point.has_records,
        ),
        cash_sales=_build_metric_comparison(
            selected_point.cash_sales,
            prev_point.cash_sales,
            baseline_has_records=prev_point.has_records,
        ),
        operating_expenses=_build_metric_comparison(
            selected_point.operating_expenses,
            prev_point.operating_expenses,
            baseline_has_records=prev_point.has_records,
        ),
        net_movement=_build_metric_comparison(
            selected_point.net_movement,
            prev_point.net_movement,
            baseline_has_records=prev_point.has_records,
        ),
        money_received=_build_metric_comparison(
            selected_point.money_received,
            prev_point.money_received,
            baseline_has_records=prev_point.has_records,
        ),
        credit_issued=_build_metric_comparison(
            selected_point.credit_issued,
            prev_point.credit_issued,
            baseline_has_records=prev_point.has_records,
        ),
        repayments_received=_build_metric_comparison(
            selected_point.repayments_received,
            prev_point.repayments_received,
            baseline_has_records=prev_point.has_records,
        ),
        new_outstanding_credit=selected_point.new_unpaid_credit,
    )

    # Previous up-to-7 closed business days average (strictly excluding selected_date)
    sample_n = len(prior_closed_dates_sorted)
    if sample_n == 0:
        insufficient = True
        def _avg(key: str) -> Decimal | None:
            return None
    else:
        insufficient = False
        divisor = Decimal(sample_n)

        def _avg(key: str) -> Decimal | None:
            total = sum((agg_map.get(d, _empty_day_metrics())[key] for d in prior_closed_dates_sorted), ZERO)
            return quantize_money(total / divisor)

    vs_prev_7_closed = ComparisonBlock(
        baseline_label="previous_7_closed_avg",
        sample_size=sample_n,
        included_dates=prior_closed_dates_sorted,
        baseline_has_records=sample_n > 0,
        is_provisional=selected_point.is_provisional,
        operating_income=_build_metric_comparison(
            selected_point.operating_income,
            _avg("operating_income"),
            insufficient_history=insufficient,
        ),
        cash_sales=_build_metric_comparison(
            selected_point.cash_sales,
            _avg("cash_sales"),
            insufficient_history=insufficient,
        ),
        operating_expenses=_build_metric_comparison(
            selected_point.operating_expenses,
            _avg("operating_expenses"),
            insufficient_history=insufficient,
        ),
        net_movement=_build_metric_comparison(
            selected_point.net_movement,
            _avg("net_movement"),
            insufficient_history=insufficient,
        ),
        money_received=_build_metric_comparison(
            selected_point.money_received,
            _avg("money_received"),
            insufficient_history=insufficient,
        ),
        credit_issued=_build_metric_comparison(
            selected_point.credit_issued,
            _avg("credit_issued"),
            insufficient_history=insufficient,
        ),
        repayments_received=_build_metric_comparison(
            selected_point.repayments_received,
            _avg("repayments_received"),
            insufficient_history=insufficient,
        ),
        new_outstanding_credit=selected_point.new_unpaid_credit,
    )

    series = points_30 if range_days == 30 else points_7
    return PerformanceAnalyticsResponse(
        selected_date=selected_date,
        range_days=range_days,
        selected_day=selected_point,
        previous_calendar_day=prev_point,
        vs_previous_day=vs_prev_day,
        vs_previous_7_closed_avg=vs_prev_7_closed,
        period_7d=_summarize_period(points_7),
        period_30d=_summarize_period(points_30),
        series=series,
    )

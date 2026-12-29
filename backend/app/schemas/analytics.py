from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, field_serializer


def _fmt_optional_money(value: Decimal | None) -> str | None:
    if value is None:
        return None
    return f"{value:.2f}"


class MetricComparison(BaseModel):
    current: Decimal
    baseline: Decimal | None
    absolute_change: Decimal | None
    percentage_change: Decimal | None
    unavailable_reason: Literal[
        "zero_baseline",
        "negative_baseline",
        "missing_records",
        "insufficient_history",
    ] | None = None

    @field_serializer("current", "baseline", "absolute_change", "percentage_change")
    def serialize_decimal(self, value: Decimal | None) -> str | None:
        return _fmt_optional_money(value)


class DailyPerformancePoint(BaseModel):
    business_date: date
    operating_income: Decimal
    ordinary_sales: Decimal
    other_operating_income: Decimal
    cash_sales: Decimal
    digital_sales: Decimal
    credit_sales: Decimal
    operating_expenses: Decimal
    net_movement: Decimal
    money_received: Decimal
    credit_issued: Decimal
    new_unpaid_credit: Decimal
    repayments_received: Decimal
    subsequent_repayments: Decimal
    outstanding_credit_eod: Decimal
    transaction_count: int
    closing_status: Literal["open", "closed"]
    is_provisional: bool
    has_records: bool

    @field_serializer(
        "operating_income",
        "ordinary_sales",
        "other_operating_income",
        "cash_sales",
        "digital_sales",
        "credit_sales",
        "operating_expenses",
        "net_movement",
        "money_received",
        "credit_issued",
        "new_unpaid_credit",
        "repayments_received",
        "subsequent_repayments",
        "outstanding_credit_eod",
    )
    def serialize_money(self, value: Decimal) -> str:
        return f"{value:.2f}"


class PeriodTotals(BaseModel):
    start_date: date
    end_date: date
    days_count: int
    recorded_days_count: int
    operating_income: Decimal
    ordinary_sales: Decimal
    other_operating_income: Decimal
    cash_sales: Decimal
    digital_sales: Decimal
    credit_sales: Decimal
    operating_expenses: Decimal
    net_movement: Decimal
    money_received: Decimal
    credit_issued: Decimal
    new_unpaid_credit: Decimal
    repayments_received: Decimal
    subsequent_repayments: Decimal
    outstanding_credit_end: Decimal
    transaction_count: int

    @field_serializer(
        "operating_income",
        "ordinary_sales",
        "other_operating_income",
        "cash_sales",
        "digital_sales",
        "credit_sales",
        "operating_expenses",
        "net_movement",
        "money_received",
        "credit_issued",
        "new_unpaid_credit",
        "repayments_received",
        "subsequent_repayments",
        "outstanding_credit_end",
    )
    def serialize_money(self, value: Decimal) -> str:
        return f"{value:.2f}"


class ComparisonBlock(BaseModel):
    baseline_label: str
    sample_size: int
    included_dates: list[date]
    baseline_has_records: bool
    is_provisional: bool
    operating_income: MetricComparison
    cash_sales: MetricComparison
    operating_expenses: MetricComparison
    net_movement: MetricComparison
    money_received: MetricComparison
    credit_issued: MetricComparison
    repayments_received: MetricComparison
    new_outstanding_credit: Decimal

    @field_serializer("new_outstanding_credit")
    def serialize_money(self, value: Decimal) -> str:
        return f"{value:.2f}"


class PerformanceAnalyticsResponse(BaseModel):
    selected_date: date
    range_days: Literal[7, 30]
    selected_day: DailyPerformancePoint
    previous_calendar_day: DailyPerformancePoint
    vs_previous_day: ComparisonBlock
    vs_previous_7_closed_avg: ComparisonBlock
    period_7d: PeriodTotals
    period_30d: PeriodTotals
    series: list[DailyPerformancePoint]

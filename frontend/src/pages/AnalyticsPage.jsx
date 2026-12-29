import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Banknote, HandCoins, Info, TrendingDown, TrendingUp } from "lucide-react";
import { analyticsApi } from "../api/analyticsApi";
import TrendChart from "../components/analytics/TrendChart";
import KpiCard from "../components/common/KpiCard";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import AppShell from "../components/layout/AppShell";
import { useAuth } from "../context/AuthContext";
import { useBusinessDate } from "../context/DateContext";
import { useI18n } from "../context/I18nContext";
import { computeCreditPaymentBreakdown } from "../utils/creditMath";
import {
  formatPercentageChange,
  formatSignedMoneyChange,
  getUnavailableReasonKey,
} from "../utils/analyticsDisplay";

function ComparisonRow({ label, comparison, neutral = false }) {
  const { t, formatMoney } = useI18n();
  if (!comparison) return null;
  const pct = formatPercentageChange(comparison);
  const reasonKey = getUnavailableReasonKey(comparison.unavailable_reason);
  const absStr =
    comparison.absolute_change !== null && comparison.absolute_change !== undefined
      ? formatSignedMoneyChange(comparison.absolute_change)
      : "—";
  const isPos = String(comparison.absolute_change || "").startsWith("-") === false && absStr !== "ETB 0.00" && absStr !== "—";
  const isNeg = String(comparison.absolute_change || "").startsWith("-");

  return (
    <div className="py-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs sm:text-sm">
      <div className="min-w-0">
        <p className="font-medium text-slate-700">{label}</p>
        <p className="text-[11px] text-slate-500">
          {formatMoney(comparison.current)}
          {comparison.baseline !== null && comparison.baseline !== undefined
            ? ` ${t("analytics.vsLabel")} ${formatMoney(comparison.baseline)}`
            : ""}
        </p>
      </div>
      <div className="text-right">
        <div className="flex items-center justify-end gap-1.5 flex-wrap">
          <span
            className={`font-semibold tabular-nums whitespace-nowrap ${
              neutral
                ? "text-slate-800"
                : isPos
                  ? "text-emerald-700"
                  : isNeg
                    ? "text-red-600"
                    : "text-slate-700"
            }`}
          >
            {absStr}
          </span>
          {pct && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                neutral
                  ? "bg-slate-100 text-slate-700"
                  : isPos
                    ? "bg-emerald-50 text-emerald-700"
                    : isNeg
                      ? "bg-red-50 text-red-700"
                      : "bg-slate-100 text-slate-600"
              }`}
            >
              {pct}
            </span>
          )}
        </div>
        {reasonKey && <p className="text-[11px] text-slate-500 mt-0.5">{t(reasonKey)}</p>}
      </div>
    </div>
  );
}

export default function AnalyticsPage() {
  const { user } = useAuth();
  const { businessDate } = useBusinessDate();
  const { t, tError, formatDate, formatMoney } = useI18n();

  const [rangeDays, setRangeDays] = useState(7);
  const [data, setData] = useState(null);
  const [settledKey, setSettledKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const abortRef = useRef(null);
  const activeDateRef = useRef(businessDate);
  const activeRangeRef = useRef(rangeDays);
  const activeUserRef = useRef(user?.id ?? null);
  activeDateRef.current = businessDate;
  activeRangeRef.current = rangeDays;
  activeUserRef.current = user?.id ?? null;
  const currentKey = `${businessDate}:${rangeDays}:${user?.id ?? ""}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const loadAnalytics = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;
    const reqDate = businessDate;
    const reqRange = rangeDays;
    const reqUser = user?.id ?? null;
    const reqKey = `${reqDate}:${reqRange}:${reqUser ?? ""}`;

    setLoading(true);
    setError("");
    try {
      const resp = await analyticsApi.getPerformance(
        { date: reqDate, range: reqRange },
        { signal: controller.signal }
      );
      if (
        !mountedRef.current ||
        seq !== seqRef.current ||
        reqDate !== activeDateRef.current ||
        reqRange !== activeRangeRef.current ||
        reqUser !== activeUserRef.current
      ) {
        return;
      }
      if (!resp || resp.selected_date !== reqDate || Number(resp.range_days) !== reqRange) {
        setData(null);
        setError(t("analytics.loadFailed"));
        return;
      }
      setData(resp);
      setSettledKey(reqKey);
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (
        !mountedRef.current ||
        seq !== seqRef.current ||
        reqDate !== activeDateRef.current ||
        reqRange !== activeRangeRef.current ||
        reqUser !== activeUserRef.current
      ) {
        return;
      }
      setData(null);
      setError(tError(err, "analytics.loadFailed"));
    } finally {
      if (
        mountedRef.current &&
        seq === seqRef.current &&
        reqDate === activeDateRef.current &&
        reqRange === activeRangeRef.current &&
        reqUser === activeUserRef.current
      ) {
        setLoading(false);
      }
    }
  }, [businessDate, rangeDays, user?.id, t, tError]);

  useEffect(() => {
    setData(null);
    setError("");
    loadAnalytics();
    return () => abortRef.current?.abort();
  }, [loadAnalytics]);

  const isTransitioning = settledKey !== currentKey;
  const activeData = isTransitioning ? null : data;
  const activeLoading = loading || isTransitioning;
  const activePeriod = activeData ? (rangeDays === 30 ? activeData.period_30d : activeData.period_7d) : null;

  return (
    <AppShell title={t("analytics.title")}>
      <div className="space-y-4 sm:space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-xs sm:text-sm text-slate-600">{t("analytics.subtitle")}</p>
            {activeData && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span
                  className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold ${
                    activeData.selected_day.is_provisional
                      ? "bg-blue-50 text-brand-navy border-blue-200"
                      : "bg-emerald-50 text-emerald-700 border-emerald-200"
                  }`}
                >
                  {activeData.selected_day.is_provisional
                    ? t("analytics.provisionalBadge")
                    : t("analytics.closedDayBadge")}
                </span>
              </div>
            )}
          </div>

          <div role="group" aria-label={t("analytics.title")} className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
            {[7, 30].map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={rangeDays === d}
                onClick={() => setRangeDays(d)}
                className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                  rangeDays === d
                    ? "bg-white text-brand-navy shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {d === 7 ? t("analytics.range7d") : t("analytics.range30d")}
              </button>
            ))}
          </div>
        </div>

        {activeLoading ? (
          <LoadingState message={t("analytics.loading")} />
        ) : error ? (
          <ErrorState title={t("dashboard.loadFailedTitle")} description={error} onRetry={loadAnalytics} />
        ) : (
          activeData &&
          activePeriod && (
            <>
              {activeData.selected_day.is_provisional && (
                <div role="note" className="rounded-xl bg-blue-50 border border-blue-200 px-4 py-2.5 text-xs text-brand-navy flex items-start gap-2">
                  <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{t("analytics.provisionalHint")}</span>
                </div>
              )}

              {/* Period KPI summary */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-brand-navy">
                    {t("analytics.periodSummaryTitle", {
                      days: rangeDays,
                      start: formatDate(activePeriod.start_date),
                      end: formatDate(activePeriod.end_date),
                    })}
                  </h2>
                  <span className="text-xs text-slate-500">
                    {t("analytics.recordedDays", {
                      recorded: activePeriod.recorded_days_count,
                      total: activePeriod.days_count,
                    })}
                  </span>
                </div>

                <div className="grid grid-cols-1 min-[360px]:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
                  <KpiCard
                    title={t("analytics.operatingIncome")}
                    value={formatMoney(activePeriod.operating_income)}
                    sublabel={`${t("analytics.ordinarySales")}: ${formatMoney(activePeriod.ordinary_sales)} · ${t("analytics.otherIncome")}: ${formatMoney(activePeriod.other_operating_income)}`}
                    icon={TrendingUp}
                    iconBgClass="bg-emerald-50 text-emerald-700"
                    valueClass="text-emerald-700"
                  />
                  <KpiCard
                    title={t("analytics.operatingExpenses")}
                    value={formatMoney(activePeriod.operating_expenses)}
                    icon={TrendingDown}
                    iconBgClass="bg-red-50 text-red-600"
                    valueClass="text-slate-900"
                  />
                  <KpiCard
                    title={t("analytics.moneyReceived")}
                    value={formatMoney(activePeriod.money_received)}
                    sublabel={`${t("analytics.netMovement")}: ${formatMoney(activePeriod.net_movement, { signed: true })}`}
                    icon={Banknote}
                    iconBgClass="bg-blue-50 text-brand-blue"
                    valueClass="text-brand-navy"
                  />
                  <KpiCard
                    highlight
                    title={t("analytics.outstandingEod")}
                    value={formatMoney(activePeriod.outstanding_credit_end)}
                    sublabel={(() => {
                      const cb = computeCreditPaymentBreakdown(activePeriod);
                      return t("analytics.outstandingBreakdown", {
                        issued: formatMoney(cb.issued),
                        paidAtSale: formatMoney(cb.paidAtSale),
                        later: formatMoney(cb.laterRepayments),
                        repaid: formatMoney(cb.totalPayments),
                      });
                    })()}
                    icon={HandCoins}
                    iconBgClass="bg-amber-50 text-amber-800"
                    valueClass="text-brand-navy"
                  />
                </div>
              </div>

              {/* Comparison Cards */}
              <section className="space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-semibold text-brand-navy">
                    {t("analytics.comparisonsTitle")}
                  </h2>
                  <p className="text-xs text-slate-500">{t("analytics.expenseNeutralNote")}</p>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Vs Previous Calendar Day */}
                  <div className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 shadow-xs">
                    <div className="pb-2 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-brand-navy">
                        {t("analytics.vsYesterdayTitle", {
                          date: formatDate(activeData.previous_calendar_day.business_date),
                        })}
                      </h3>
                      {!activeData.previous_calendar_day.has_records && (
                        <span className="text-[11px] font-medium text-amber-800 bg-amber-50 px-2 py-0.5 rounded">
                          {t("analytics.noRecordsDay")}
                        </span>
                      )}
                    </div>
                    <div className="divide-y divide-slate-100">
                      <ComparisonRow
                        label={t("analytics.operatingIncome")}
                        comparison={activeData.vs_previous_day.operating_income}
                      />
                      <ComparisonRow
                        label={t("analytics.cashSales")}
                        comparison={activeData.vs_previous_day.cash_sales}
                      />
                      <ComparisonRow
                        label={t("analytics.operatingExpenses")}
                        comparison={activeData.vs_previous_day.operating_expenses}
                        neutral
                      />
                      <ComparisonRow
                        label={t("analytics.netMovement")}
                        comparison={activeData.vs_previous_day.net_movement}
                      />
                      <ComparisonRow
                        label={t("analytics.moneyReceived")}
                        comparison={activeData.vs_previous_day.money_received}
                      />
                      <div className="py-2.5 flex justify-between items-baseline text-xs sm:text-sm">
                        <span className="font-medium text-slate-700">
                          {t("analytics.newOutstandingCredit")}
                        </span>
                        <span className="font-bold tabular-nums text-amber-800">
                          {formatMoney(activeData.vs_previous_day.new_outstanding_credit)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Vs Previous 7 Closed Business Days Average */}
                  <div className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 shadow-xs">
                    <div className="pb-2 border-b border-slate-100 space-y-1">
                      <h3 className="text-sm font-bold text-brand-navy">
                        {activeData.vs_previous_7_closed_avg.sample_size > 0
                          ? t("analytics.vsAvg7Title", {
                              count: activeData.vs_previous_7_closed_avg.sample_size,
                            })
                          : t("analytics.vsAvg7NoHistory")}
                      </h3>
                      {activeData.vs_previous_7_closed_avg.included_dates.length > 0 && (
                        <p className="text-[11px] text-slate-500">
                          {t("analytics.sampleDatesLabel", {
                            dates: activeData.vs_previous_7_closed_avg.included_dates
                              .map((d) => formatDate(d))
                              .join(", "),
                          })}
                        </p>
                      )}
                    </div>
                    <div className="divide-y divide-slate-100">
                      <ComparisonRow
                        label={t("analytics.operatingIncome")}
                        comparison={activeData.vs_previous_7_closed_avg.operating_income}
                      />
                      <ComparisonRow
                        label={t("analytics.cashSales")}
                        comparison={activeData.vs_previous_7_closed_avg.cash_sales}
                      />
                      <ComparisonRow
                        label={t("analytics.operatingExpenses")}
                        comparison={activeData.vs_previous_7_closed_avg.operating_expenses}
                        neutral
                      />
                      <ComparisonRow
                        label={t("analytics.netMovement")}
                        comparison={activeData.vs_previous_7_closed_avg.net_movement}
                      />
                      <ComparisonRow
                        label={t("analytics.moneyReceived")}
                        comparison={activeData.vs_previous_7_closed_avg.money_received}
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* Trend Chart */}
              <TrendChart series={activeData.series} rangeDays={rangeDays} />

              {/* Daily Breakdown Table */}
              <section className="rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-xs">
                <div className="px-4 sm:px-6 py-4 border-b border-slate-100 flex items-center gap-2">
                  <Activity className="h-4 w-4 text-brand-blue" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-brand-navy">
                    {t("analytics.dailyBreakdownTitle")}
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs sm:text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                        <th className="py-2.5 pl-4 pr-3 whitespace-nowrap">{t("analytics.colDate")}</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">{t("analytics.colDayStatus")}</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">{t("analytics.colIncome")}</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">{t("analytics.colExpenses")}</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">{t("analytics.colNet")}</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">{t("analytics.colCollected")}</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">{t("analytics.colCreditIssued")}</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">{t("analytics.colRepayments")}</th>
                        <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">{t("analytics.colCreditEod")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {[...activeData.series].reverse().map((p) => (
                        <tr key={p.business_date} className={p.has_records ? "" : "text-slate-400"}>
                          <td className="py-2.5 pl-4 pr-3 whitespace-nowrap font-medium text-slate-800">
                            {formatDate(p.business_date)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-xs">
                            {!p.has_records
                              ? t("analytics.noRecordsDay")
                              : p.closing_status === "closed"
                                ? t("common.closed")
                                : t("common.provisional")}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-emerald-700 whitespace-nowrap">
                            {p.has_records ? formatMoney(p.operating_income) : "—"}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-red-600 whitespace-nowrap">
                            {p.has_records ? formatMoney(p.operating_expenses) : "—"}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                            {p.has_records ? formatMoney(p.net_movement, { signed: true }) : "—"}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                            {p.has_records ? formatMoney(p.money_received) : "—"}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                            {p.has_records ? formatMoney(p.credit_issued) : "—"}
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                            {p.has_records ? formatMoney(p.repayments_received) : "—"}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right tabular-nums whitespace-nowrap">
                            {formatMoney(p.outstanding_credit_eod)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )
        )}
      </div>
    </AppShell>
  );
}

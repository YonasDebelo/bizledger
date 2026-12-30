import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  HandCoins,
  Lock,
  Plus,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { Link } from "react-router-dom";
import { closingsApi } from "../api/closingsApi";
import { dashboardApi } from "../api/dashboardApi";
import ReconciliationBanner from "../components/closing/ReconciliationBanner";
import KpiCard from "../components/common/KpiCard";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import PaymentMethodBreakdown from "../components/dashboard/PaymentMethodBreakdown";
import RecentTransactionsCard from "../components/dashboard/RecentTransactionsCard";
import AppShell from "../components/layout/AppShell";
import TransactionModal from "../components/transactions/TransactionModal";
import UnresolvedTransactionBanner from "../components/transactions/UnresolvedTransactionBanner";
import { useBusinessDate } from "../context/DateContext";
import { useI18n } from "../context/I18nContext";
import { useTransactionEntry } from "../hooks/useTransactionEntry";
import { computeCreditPaymentBreakdown } from "../utils/creditMath";
import {
  isMatchingDashboardPayload,
  resolveRenderDashboardState,
} from "../utils/dashboardDisplay";

export default function DashboardPage() {
  const { businessDate } = useBusinessDate();
  const { t, tError, formatDate, formatMoney } = useI18n();
  const [summary, setSummary] = useState(null);
  const [closing, setClosing] = useState(null);
  const [settledBusinessDate, setSettledBusinessDate] = useState(businessDate);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const currentDateRef = useRef(businessDate);
  const abortRef = useRef(null);
  currentDateRef.current = businessDate;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const loadDashboard = useCallback(
    async (targetDate = currentDateRef.current) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const requestSeq = ++loadSeqRef.current;
      setSettledBusinessDate(targetDate);
      setLoading(true);
      setError("");
      setSummary(null);
      setClosing(null);

      try {
        const [summaryData, closingData] = await Promise.all([
          dashboardApi.getSummary(targetDate, { signal: controller.signal }),
          closingsApi.getByDate(targetDate, { signal: controller.signal }),
        ]);
        if (
          !mountedRef.current ||
          !isMatchingDashboardPayload({
            requestSeq,
            currentSeq: loadSeqRef.current,
            requestedDate: targetDate,
            currentDate: currentDateRef.current,
            summaryData,
            closingData,
          })
        ) {
          return;
        }
        setSummary(summaryData);
        setClosing(closingData);
      } catch (err) {
        if (err?.name === "AbortError") {
          return;
        }
        if (
          !mountedRef.current ||
          requestSeq !== loadSeqRef.current ||
          targetDate !== currentDateRef.current
        ) {
          return;
        }
        setSummary(null);
        setClosing(null);
        setError(tError(err, "dashboard.loadFailedDesc"));
      } finally {
        if (
          mountedRef.current &&
          requestSeq === loadSeqRef.current &&
          targetDate === currentDateRef.current
        ) {
          setLoading(false);
        }
      }
    },
    [tError]
  );

  const refreshDashboardAfterSave = useCallback(async ({ targetDate } = {}) => {
    const requestedDate = targetDate || currentDateRef.current;
    const requestSeq = ++loadSeqRef.current;
    const [summaryData, closingData] = await Promise.all([
      dashboardApi.getSummary(requestedDate),
      closingsApi.getByDate(requestedDate),
    ]);
    if (
      !mountedRef.current ||
      !isMatchingDashboardPayload({
        requestSeq,
        currentSeq: loadSeqRef.current,
        requestedDate,
        currentDate: currentDateRef.current,
        summaryData,
        closingData,
      })
    ) {
      return;
    }
    setSettledBusinessDate(requestedDate);
    setSummary(summaryData);
    setClosing(closingData);
    setError("");
  }, []);

  const entry = useTransactionEntry({
    onRefreshCurrentDate: refreshDashboardAfterSave,
    refreshFailureMessage: t("dashboard.refreshWarning"),
  });

  useEffect(() => {
    currentDateRef.current = businessDate;
    loadDashboard(businessDate);
    return () => {
      abortRef.current?.abort();
    };
  }, [businessDate, loadDashboard]);

  const renderState = resolveRenderDashboardState({
    businessDate,
    settledBusinessDate,
    summary,
    closing,
    loading,
    error,
  });

  const activeSummary = renderState.summary;
  const activeClosing = renderState.closing;
  const dayClosed = activeClosing?.status === "closed";

  const isNegativeNet = activeSummary && String(activeSummary.net_movement).startsWith("-");
  const hasExpectedCash = activeClosing && activeClosing.expected_cash !== null;
  const isNegativeExpected =
    hasExpectedCash && String(activeClosing.expected_cash).startsWith("-");

  return (
    <AppShell title={t("dashboard.title")}>
      <div className="space-y-4 sm:space-y-5">
        {/* Dashboard Quick Entry & Context Row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <p className="text-xs sm:text-sm text-slate-600">
            {dayClosed
              ? t("dashboard.closedNotice", { date: formatDate(businessDate) })
              : t("dashboard.overviewFor", { date: formatDate(businessDate) })}
          </p>
          <button
            type="button"
            disabled={renderState.loading || Boolean(renderState.error) || dayClosed}
            title={dayClosed ? t("dashboard.closedNotice", { date: formatDate(businessDate) }) : undefined}
            onClick={() => entry.openCreateModal(dayClosed)}
            className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-sm px-4 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors duration-150 inline-flex items-center gap-1.5 shrink-0"
          >
            {dayClosed ? (
              <Lock className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Plus className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{t("dashboard.addTransaction")}</span>
          </button>
        </div>

        <UnresolvedTransactionBanner
          attempt={entry.unresolvedTxAttempt}
          refreshLabel={t("dashboard.refreshDashboard")}
          onRefresh={() => loadDashboard(businessDate)}
          onReviewAndRetry={entry.openResolveModal}
          onDismiss={() => entry.clearUnresolvedTxAttempt()}
        />

        {entry.saveConfirmation && !entry.refreshWarning && (
          <div
            role="status"
            aria-live="polite"
            className="biz-panel-reveal rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm text-emerald-900"
          >
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
              <span>{entry.saveConfirmation}</span>
            </div>
            <button
              type="button"
              onClick={() => entry.setSaveConfirmation("")}
              className="text-xs font-semibold text-emerald-800 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              {t("common.dismiss")}
            </button>
          </div>
        )}

        {entry.refreshWarning && (
          <div
            role="alert"
            className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 text-sm text-amber-900 font-medium">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>{entry.refreshWarning}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                entry.setRefreshWarning("");
                loadDashboard(businessDate);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("dashboard.refreshDashboard")}</span>
            </button>
          </div>
        )}

        {renderState.loading ? (
          <LoadingState message={t("dashboard.loadingSummary")} />
        ) : renderState.error ? (
          <ErrorState
            title={t("dashboard.loadFailedTitle")}
            description={renderState.error}
            onRetry={() => loadDashboard(businessDate)}
          />
        ) : (
          activeSummary &&
          activeClosing && (
            <div className="space-y-5 sm:space-y-6">
              {/* 4-Card Primary KPI Grid */}
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
                <KpiCard
                  title={t("dashboard.totalIncome")}
                  value={formatMoney(activeSummary.total_income)}
                  sublabel={t("dashboard.incomeSublabel")}
                  icon={TrendingUp}
                  iconBgClass="bg-emerald-50 text-emerald-700"
                  valueClass="text-emerald-700"
                />
                <KpiCard
                  title={t("dashboard.totalExpenses")}
                  value={formatMoney(activeSummary.total_expenses)}
                  icon={TrendingDown}
                  iconBgClass="bg-red-50 text-red-600"
                  valueClass="text-slate-900"
                />
                <KpiCard
                  title={t("dashboard.netMovement")}
                  value={formatMoney(activeSummary.net_movement, { signed: true })}
                  sublabel={t("dashboard.netMovementSublabel")}
                  icon={Activity}
                  iconBgClass={
                    isNegativeNet ? "bg-red-50 text-red-600" : "bg-emerald-50 text-emerald-700"
                  }
                  valueClass={isNegativeNet ? "text-red-600" : "text-emerald-700"}
                />
                <KpiCard
                  title={t("dashboard.expectedDrawerCash")}
                  highlight
                  value={hasExpectedCash ? formatMoney(activeClosing.expected_cash) : t("common.notSet")}
                  sublabel={
                    activeClosing.status === "closed"
                      ? t("dashboard.expectedClosedSublabel")
                      : hasExpectedCash
                        ? t("dashboard.expectedOpenSublabel")
                        : t("dashboard.expectedUnsetSublabel")
                  }
                  icon={Wallet}
                  iconBgClass={
                    isNegativeExpected ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-brand-blue"
                  }
                  valueClass={
                    isNegativeExpected
                      ? "text-amber-800"
                      : hasExpectedCash
                        ? "text-brand-navy"
                        : "text-slate-600"
                  }
                />
              </div>

              {/* Compact Credit & Performance Snapshot Strip */}
              <section
                aria-label={t("dashboard.creditSnapshotTitle")}
                className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:px-6 sm:py-4 shadow-[0_1px_2px_rgba(15,29,64,0.04)] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
              >
                <div className="grid grid-cols-1 min-[420px]:grid-cols-3 gap-3 sm:gap-6 flex-1 min-w-0">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-600 flex items-center gap-1.5">
                      <HandCoins className="h-3.5 w-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                      <span className="truncate">{t("dashboard.outstandingCreditLabel")}</span>
                    </p>
                    <p className="text-base font-bold tabular-nums text-brand-navy mt-0.5">
                      {formatMoney(activeSummary.outstanding_credit_as_of_date ?? "0.00")}
                    </p>
                    {Number(activeSummary.overdue_credit_amount || 0) > 0 && (
                      <p className="text-[11px] font-semibold text-red-600 mt-0.5">
                        {(() => {
                          const overdueCount = Number(activeSummary.overdue_customer_count || 0);
                          return t(
                            overdueCount === 1
                              ? "dashboard.overdueAlertOne"
                              : "dashboard.overdueAlert",
                            {
                              amount: formatMoney(activeSummary.overdue_credit_amount),
                              count: overdueCount,
                            }
                          );
                        })()}
                      </p>
                    )}
                  </div>
                  {(() => {
                    const cb = computeCreditPaymentBreakdown(activeSummary);
                    return (
                      <>
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-slate-600">
                            {t("dashboard.creditSalesTodayLabel")}
                          </p>
                          <p className="text-base font-bold tabular-nums text-slate-900 mt-0.5">
                            {formatMoney(cb.issued)}
                          </p>
                          {cb.issued !== "0.00" && (
                            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              {t("dashboard.creditSalesBreakdown", {
                                paidAtSale: formatMoney(cb.paidAtSale),
                                unpaid: formatMoney(cb.unpaidAtSale),
                              })}
                            </p>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-slate-600">
                            {t("dashboard.repaymentsTodayLabel")}
                          </p>
                          <p className="text-base font-bold tabular-nums text-emerald-700 mt-0.5">
                            {formatMoney(cb.totalPayments)}
                          </p>
                          {cb.totalPayments !== "0.00" && (
                            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              {t("dashboard.repaymentsTodayBreakdown", {
                                paidAtSale: formatMoney(cb.paidAtSale),
                                later: formatMoney(cb.laterRepayments),
                              })}
                            </p>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Link
                    to="/credit"
                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-brand-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    <span>{t("dashboard.viewCredit")}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                  <Link
                    to="/analytics"
                    className="min-h-[38px] inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 hover:bg-blue-100/70 px-3 py-1.5 text-xs font-semibold text-brand-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("dashboard.viewReports")}</span>
                  </Link>
                </div>
              </section>

              <ReconciliationBanner closing={activeClosing} />

              <PaymentMethodBreakdown summary={activeSummary} />

              <RecentTransactionsCard
                transactions={activeSummary.recent_transactions || []}
                totalCount={activeSummary.transaction_count}
                businessDate={activeSummary.business_date}
              />
            </div>
          )
        )}
      </div>

      <TransactionModal
        open={entry.modalOpen}
        initialTransaction={entry.editingTx}
        unresolvedAttempt={entry.resolvingUnresolved ? entry.unresolvedTxAttempt : null}
        defaultBusinessDate={businessDate}
        onClose={entry.closeModal}
        onSave={entry.handleSaveTransaction}
        onCreditSaved={async () => {
          await refreshDashboardAfterSave({ targetDate: businessDate }).catch(() => {});
        }}
        onPreserveUnresolvedAttempt={entry.setUnresolvedTxAttemptForUser}
        onClearUnresolvedAttempt={entry.clearUnresolvedTxAttempt}
        onReviewLedger={entry.handleReviewLedger}
      />
    </AppShell>
  );
}

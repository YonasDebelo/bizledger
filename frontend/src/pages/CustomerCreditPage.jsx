import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Download,
  HandCoins,
  Plus,
  Search,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";
import { creditApi } from "../api/creditApi";
import { exportsApi } from "../api/exportsApi";
import KpiCard from "../components/common/KpiCard";
import PaginationBar from "../components/common/PaginationBar";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import CustomerFormModal from "../components/credit/CustomerFormModal";
import AppShell from "../components/layout/AppShell";
import TransactionModal from "../components/transactions/TransactionModal";
import UnresolvedTransactionBanner from "../components/transactions/UnresolvedTransactionBanner";
import { useAuth } from "../context/AuthContext";
import { useBusinessDate } from "../context/DateContext";
import { useI18n } from "../context/I18nContext";
import { useTransactionEntry } from "../hooks/useTransactionEntry";

function CustomerStatusBadge({ status }) {
  const { t } = useI18n();
  if (status === "overdue") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{t("credit.statusBadgeOverdue")}</span>
      </span>
    );
  }
  if (status === "owing") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-900">
        <span>{t("credit.statusBadgeOwing")}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
      <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{t("credit.statusBadgeSettled")}</span>
    </span>
  );
}

export default function CustomerCreditPage() {
  const { user } = useAuth();
  const { businessDate } = useBusinessDate();
  const { t, tError, formatDate, formatMoney } = useI18n();

  const [period, setPeriod] = useState("day");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(8);

  const [summary, setSummary] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [settledKey, setSettledKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);

  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [creditSaleModalOpen, setCreditSaleModalOpen] = useState(false);

  const seqRef = useRef(0);
  const abortRef = useRef(null);
  const mountedRef = useRef(true);
  const activeDateRef = useRef(businessDate);
  const activePeriodRef = useRef(period);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeDateRef.current = businessDate;
  activePeriodRef.current = period;
  activeUserIdRef.current = user?.id ?? null;
  const currentRequestKey = `${businessDate}:${period}:${user?.id ?? ""}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedSearch) return undefined;
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
      setPage(1);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchInput, debouncedSearch]);

  const loadData = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqSeq = ++seqRef.current;
    const reqDate = businessDate;
    const reqPeriod = period;
    const reqUserId = user?.id ?? null;
    const reqKey = `${reqDate}:${reqPeriod}:${reqUserId ?? ""}`;

    setLoading(true);
    setError("");
    try {
      const [summaryData, listData] = await Promise.all([
        creditApi.getSummary({ date: reqDate, period: reqPeriod }, { signal: controller.signal }),
        creditApi.listCustomers(
          {
            search: debouncedSearch,
            status: statusFilter,
            as_of: reqDate,
            page,
            page_size: pageSize,
          },
          { signal: controller.signal }
        ),
      ]);
      if (
        !mountedRef.current ||
        reqSeq !== seqRef.current ||
        reqDate !== activeDateRef.current ||
        reqPeriod !== activePeriodRef.current ||
        reqUserId !== activeUserIdRef.current
      ) {
        return;
      }
      if (!summaryData || summaryData.as_of_date !== reqDate || summaryData.period !== reqPeriod) {
        setSummary(null);
        setCustomers([]);
        setError(t("credit.loadFailed"));
        return;
      }
      setSummary(summaryData);
      setCustomers(Array.isArray(listData?.items) ? listData.items : []);
      setTotal(Number(listData?.total) || 0);
      setTotalPages(Math.max(1, Number(listData?.total_pages) || 1));
      setSettledKey(reqKey);
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (
        !mountedRef.current ||
        reqSeq !== seqRef.current ||
        reqDate !== activeDateRef.current ||
        reqPeriod !== activePeriodRef.current ||
        reqUserId !== activeUserIdRef.current
      ) {
        return;
      }
      setSummary(null);
      setCustomers([]);
      setError(tError(err, "credit.loadFailed"));
    } finally {
      if (
        mountedRef.current &&
        reqSeq === seqRef.current &&
        reqDate === activeDateRef.current &&
        reqPeriod === activePeriodRef.current &&
        reqUserId === activeUserIdRef.current
      ) {
        setLoading(false);
      }
    }
  }, [businessDate, period, user?.id, debouncedSearch, statusFilter, page, pageSize, t, tError]);

  useEffect(() => {
    setPage(1);
    setSummary(null);
    setCustomers([]);
    setError("");
    setNotice("");
  }, [businessDate, user?.id]);

  useEffect(() => {
    loadData();
    return () => abortRef.current?.abort();
  }, [loadData]);

  const isTransitioning = settledKey !== currentRequestKey;
  const activeSummary = isTransitioning ? null : summary;
  const activeCustomers = isTransitioning ? [] : customers;
  const activeLoading = loading || isTransitioning;

  const entry = useTransactionEntry({
    onRefreshCurrentDate: async () => {
      await loadData();
    },
  });

  async function handleCreateCustomer(payload) {
    await creditApi.createCustomer(payload);
    setNotice("");
    await loadData();
  }

  async function handleExport(view) {
    setExporting(true);
    setError("");
    try {
      await exportsApi.exportCreditCsv({
        view,
        as_of: businessDate,
        status: statusFilter,
        search: debouncedSearch || undefined,
      });
    } catch (err) {
      setError(tError(err, "errors.exportFailed"));
    } finally {
      setExporting(false);
    }
  }

  const periodLabel =
    period === "30d"
      ? t("credit.period30d")
      : period === "7d"
        ? t("credit.period7d")
        : t("credit.periodDay");

  return (
    <AppShell title={t("credit.title")}>
      <div className="space-y-4 sm:space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs sm:text-sm text-slate-600">{t("credit.subtitle")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCustomerModalOpen(true)}
              className="min-h-[40px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              <span>{t("credit.newCustomer")}</span>
            </button>
            <button
              type="button"
              onClick={() => setCreditSaleModalOpen(true)}
              className="min-h-[40px] rounded-xl bg-brand-blue hover:bg-brand-blueHover px-4 py-2 text-xs sm:text-sm font-semibold text-white inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t("credit.newCreditSale")}</span>
            </button>
          </div>
        </div>

        <UnresolvedTransactionBanner
          attempt={entry.unresolvedTxAttempt}
          refreshLabel={t("common.refresh")}
          onRefresh={() => loadData()}
          onReviewAndRetry={entry.openResolveModal}
          onDismiss={() => entry.clearUnresolvedTxAttempt()}
        />

        {(notice || entry.saveConfirmation) && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex items-center justify-between gap-2 text-sm text-emerald-900"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
              {notice || entry.saveConfirmation}
            </span>
            <button
              type="button"
              onClick={() => {
                setNotice("");
                entry.setSaveConfirmation("");
              }}
              className="text-xs font-semibold text-emerald-800 hover:underline"
            >
              {t("common.dismiss")}
            </button>
          </div>
        )}

        {/* Period switcher & KPIs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label={t("credit.title")} className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
            {[
              { id: "day", label: t("credit.periodDay") },
              { id: "7d", label: t("credit.period7d") },
              { id: "30d", label: t("credit.period30d") },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={period === opt.id}
                onClick={() => setPeriod(opt.id)}
                className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                  period === opt.id
                    ? "bg-white text-brand-navy shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={exporting}
              onClick={() => handleExport("balances")}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("credit.exportBalances")}</span>
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => handleExport("repayments")}
              className="min-h-[36px] rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("credit.exportRepayments")}</span>
            </button>
          </div>
        </div>

        {activeSummary && (
          <div className="grid grid-cols-1 min-[360px]:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
            <KpiCard
              highlight
              title={t("credit.kpiOutstanding")}
              value={formatMoney(activeSummary.total_outstanding_as_of)}
              sublabel={
                activeSummary.total_outstanding_as_of !== activeSummary.total_outstanding_current
                  ? `${t("credit.kpiOutstandingAsOf", { date: formatDate(activeSummary.as_of_date) })} · ${t("credit.kpiCurrentBalance", { amount: formatMoney(activeSummary.total_outstanding_current) })}`
                  : t("credit.kpiOutstandingAsOf", { date: formatDate(activeSummary.as_of_date) })
              }
              icon={HandCoins}
              iconBgClass="bg-amber-50 text-amber-800"
              valueClass="text-brand-navy"
            />
            <KpiCard
              title={t("credit.kpiIssued", { period: periodLabel })}
              value={formatMoney(activeSummary.credit_issued_in_period)}
              sublabel={t("credit.kpiIssuedSplit", {
                paidAtSale: formatMoney(activeSummary.initial_payments_in_period ?? "0.00"),
                unpaid: formatMoney(activeSummary.new_unpaid_credit_in_period ?? "0.00"),
              })}
              icon={Plus}
              iconBgClass="bg-blue-50 text-brand-blue"
              valueClass="text-slate-900"
            />
            <KpiCard
              title={t("credit.kpiRepayments", { period: periodLabel })}
              value={formatMoney(activeSummary.repayments_received_in_period)}
              sublabel={t("credit.kpiRepaymentsSplit", {
                paidAtSale: formatMoney(activeSummary.initial_payments_in_period ?? "0.00"),
                later: formatMoney(activeSummary.subsequent_repayments_in_period ?? "0.00"),
                cash: formatMoney(activeSummary.repayments_cash_in_period),
                digital: formatMoney(activeSummary.repayments_digital_in_period),
              })}
              icon={Banknote}
              iconBgClass="bg-emerald-50 text-emerald-700"
              valueClass="text-emerald-700"
            />
            <KpiCard
              title={t("credit.kpiCustomersOwing")}
              value={String(activeSummary.customers_with_outstanding)}
              sublabel={
                Number(activeSummary.overdue_balance) > 0
                  ? t("credit.kpiOverdueSub", {
                      amount: formatMoney(activeSummary.overdue_balance),
                      count: activeSummary.overdue_customer_count,
                    })
                  : t("credit.kpiNoOverdue")
              }
              icon={Users}
              iconBgClass={
                Number(activeSummary.overdue_balance) > 0
                  ? "bg-red-50 text-red-600"
                  : "bg-slate-100 text-slate-600"
              }
              valueClass={Number(activeSummary.overdue_balance) > 0 ? "text-red-700" : "text-slate-900"}
              sublabelClass={Number(activeSummary.overdue_balance) > 0 ? "text-red-600" : "text-slate-600"}
            />
          </div>
        )}

        {/* Search & Status filter toolbar */}
        <section className="rounded-2xl bg-white border border-slate-200 p-3 sm:p-4 shadow-xs flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              inputMode="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t("credit.searchPlaceholder")}
              aria-label={t("credit.searchPlaceholder")}
              className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-10 py-2 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15"
            />
            {searchInput && (
              <button
                type="button"
                aria-label={t("common.clearSearch")}
                onClick={() => {
                  setSearchInput("");
                  setDebouncedSearch("");
                  setPage(1);
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-8 w-8 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div role="group" aria-label={t("common.status")} className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 gap-1">
            {[
              { id: "all", label: t("credit.statusAll") },
              { id: "owing", label: t("credit.statusOwing") },
              { id: "overdue", label: t("credit.statusOverdue") },
              { id: "settled", label: t("credit.statusSettled") },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={statusFilter === tab.id}
                onClick={() => {
                  setStatusFilter(tab.id);
                  setPage(1);
                }}
                className={`min-h-[36px] rounded-lg px-2.5 sm:px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                  statusFilter === tab.id
                    ? "bg-white text-brand-navy shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </section>

        <p className="text-xs text-slate-500">
          {t("credit.historicalNote", { date: formatDate(businessDate) })}
        </p>

        {activeLoading ? (
          <LoadingState message={t("credit.loading")} />
        ) : error ? (
          <ErrorState title={t("dashboard.loadFailedTitle")} description={error} onRetry={loadData} />
        ) : activeCustomers.length === 0 ? (
          <EmptyState
            title={
              debouncedSearch || statusFilter !== "all"
                ? t("credit.noMatchingCustomers")
                : t("credit.noCustomersTitle")
            }
            description={t("credit.noCustomersDesc")}
            actionLabel={debouncedSearch || statusFilter !== "all" ? t("common.resetFilters") : t("credit.newCustomer")}
            onAction={() => {
              if (debouncedSearch || statusFilter !== "all") {
                setSearchInput("");
                setDebouncedSearch("");
                setStatusFilter("all");
                setPage(1);
              } else {
                setCustomerModalOpen(true);
              }
            }}
          />
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden md:block rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-500">
                      <th className="py-3 pl-5 pr-3">{t("credit.colCustomer")}</th>
                      <th className="py-3 px-3 text-right">{t("credit.colAsOfOutstanding", { date: formatDate(businessDate) })}</th>
                      <th className="py-3 px-3 text-right">{t("credit.colOutstanding")}</th>
                      <th className="py-3 px-3">{t("credit.colLastActivity")}</th>
                      <th className="py-3 px-3">{t("credit.colStatus")}</th>
                      <th className="py-3 pl-3 pr-5 text-right">{t("common.actions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {activeCustomers.map((cust) => (
                      <tr key={cust.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3.5 pl-5 pr-3">
                          <Link
                            to={`/credit/${cust.id}`}
                            className="font-semibold text-brand-navy hover:text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                          >
                            {cust.name}
                          </Link>
                          {cust.overdue_count > 0 && (
                            <p className="text-xs text-red-600 mt-0.5">
                              {t("credit.kpiOverdueSub", {
                                amount: formatMoney(cust.overdue_amount),
                                count: cust.overdue_count,
                              })}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-3 text-right font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                          {formatMoney(cust.as_of_outstanding)}
                        </td>
                        <td className="py-3.5 px-3 text-right font-semibold tabular-nums text-slate-700 whitespace-nowrap">
                          {formatMoney(cust.outstanding_balance)}
                        </td>
                        <td className="py-3.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                          {cust.last_activity_date ? formatDate(cust.last_activity_date) : "—"}
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <CustomerStatusBadge status={cust.status} />
                        </td>
                        <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                          <Link
                            to={`/credit/${cust.id}`}
                            className="inline-flex items-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-brand-blue hover:bg-blue-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                          >
                            {t("common.details")}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Mobile cards */}
            <div className="md:hidden space-y-2.5">
              {activeCustomers.map((cust) => (
                <Link
                  key={cust.id}
                  to={`/credit/${cust.id}`}
                  className="block rounded-2xl bg-white border border-slate-200 p-4 shadow-xs space-y-2 hover:border-brand-blue/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-brand-navy truncate">{cust.name}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {cust.last_activity_date ? formatDate(cust.last_activity_date) : "—"}
                      </p>
                    </div>
                    <CustomerStatusBadge status={cust.status} />
                  </div>
                  <div className="flex items-baseline justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
                    <span className="text-slate-600">{t("credit.colOutstanding")}</span>
                    <span className="text-base font-bold tabular-nums text-slate-900">
                      {formatMoney(cust.as_of_outstanding)}
                    </span>
                  </div>
                </Link>
              ))}
            </div>

            <PaginationBar
              page={page}
              pageSize={pageSize}
              total={total}
              totalPages={totalPages}
              onPageChange={setPage}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
            />
          </>
        )}
      </div>

      <CustomerFormModal
        open={customerModalOpen}
        onClose={() => setCustomerModalOpen(false)}
        onSave={handleCreateCustomer}
      />

      <TransactionModal
        open={creditSaleModalOpen || (entry.modalOpen && entry.resolvingUnresolved)}
        unresolvedAttempt={entry.resolvingUnresolved ? entry.unresolvedTxAttempt : null}
        defaultBusinessDate={businessDate}
        defaultCreditMode={!entry.resolvingUnresolved}
        onClose={() => {
          setCreditSaleModalOpen(false);
          entry.closeModal();
        }}
        onSave={entry.handleSaveTransaction}
        onCreditSaved={async () => {
          await loadData();
        }}
        onPreserveUnresolvedAttempt={entry.setUnresolvedTxAttemptForUser}
        onClearUnresolvedAttempt={entry.clearUnresolvedTxAttempt}
        onReviewLedger={entry.handleReviewLedger}
      />
    </AppShell>
  );
}

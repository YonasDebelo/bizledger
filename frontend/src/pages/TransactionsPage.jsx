import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Download,
  Info,
  Lock,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";
import { closingsApi } from "../api/closingsApi";
import { exportsApi } from "../api/exportsApi";
import { transactionsApi } from "../api/transactionsApi";
import ConfirmDialog from "../components/common/ConfirmDialog";
import PaginationBar from "../components/common/PaginationBar";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import AppShell from "../components/layout/AppShell";
import TransactionCardList from "../components/transactions/TransactionCardList";
import TransactionDetailModal from "../components/transactions/TransactionDetailModal";
import TransactionModal from "../components/transactions/TransactionModal";
import TransactionTable from "../components/transactions/TransactionTable";
import UnresolvedTransactionBanner from "../components/transactions/UnresolvedTransactionBanner";
import { useAuth } from "../context/AuthContext";
import { useBusinessDate } from "../context/DateContext";
import { useI18n } from "../context/I18nContext";
import { useTransactionEntry } from "../hooks/useTransactionEntry";
import { CASH_MOVEMENT_OPTIONS, ENTRY_KINDS } from "../utils/transactionClassification";
import {
  DEFAULT_TRANSACTION_FILTERS,
  buildTransactionListParams,
  countSecondaryFilters,
  getSecondaryFilterChips,
  isCurrentTransactionListResult,
  isMovementSubtypeApplicable,
  resolveFilterTransition,
  resolveRenderTransactionsState,
} from "../utils/transactionFilters";

const PRIMARY_CLASSIFICATION_TABS = [
  { id: "all", labelKey: "transactions.tabAll" },
  { id: "income", labelKey: "transactions.tabIncome" },
  { id: "expense", labelKey: "transactions.tabExpense" },
  { id: "cash_movement", labelKey: "transactions.tabCashMovement" },
  { id: "credit", labelKey: "transactions.tabCredit" },
];

export default function TransactionsPage() {
  const { user } = useAuth();
  const { businessDate } = useBusinessDate();
  const { t, tError, formatDate, formatMoney, formatTime } = useI18n();
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportError, setExportError] = useState("");

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filters, setFilters] = useState(DEFAULT_TRANSACTION_FILTERS);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [incompatibilityNotice, setIncompatibilityNotice] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(8);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [dayClosed, setDayClosed] = useState(false);
  const [settledBusinessDate, setSettledBusinessDate] = useState(businessDate);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [detailTx, setDetailTx] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [deletingTx, setDeletingTx] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const mountedRef = useRef(true);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;
  const activeDateRef = useRef(businessDate);
  activeDateRef.current = businessDate;
  const listSeqRef = useRef(0);
  const listAbortRef = useRef(null);
  const filterToggleBtnRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    listSeqRef.current += 1;
    listAbortRef.current?.abort();
    setDetailTx(null);
    setDeletingTx(null);
  }, [user?.id]);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedSearch) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
      setPage(1);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchInput, debouncedSearch]);

  useEffect(() => {
    listAbortRef.current?.abort();
    setDetailTx(null);
    setDeletingTx(null);
    setPage(1);
  }, [businessDate]);

  const loadTransactions = useCallback(
    async ({ targetPage } = {}) => {
      const effectivePage = typeof targetPage === "number" ? targetPage : page;
      const requestSeq = ++listSeqRef.current;
      const requestOwnerId = activeUserIdRef.current;
      const requestDate = businessDate;

      listAbortRef.current?.abort();
      const abortController = new AbortController();
      listAbortRef.current = abortController;

      let clamped = false;
      setLoading(true);
      setError("");
      try {
        const params = buildTransactionListParams({
          businessDate: requestDate,
          debouncedSearch,
          filters,
          page: effectivePage,
          pageSize,
        });

        const [data, closing] = await Promise.all([
          transactionsApi.list(params, { signal: abortController.signal }),
          closingsApi.getByDate(requestDate),
        ]);
        if (
          !isCurrentTransactionListResult({
            isMounted: mountedRef.current,
            requestSeq,
            activeSeq: listSeqRef.current,
            requestDate,
            activeDate: activeDateRef.current,
            attemptOwnerId: requestOwnerId,
            currentOwnerId: activeUserIdRef.current,
          })
        ) {
          return;
        }

        const nextItems = Array.isArray(data?.items) ? data.items : [];
        const nextTotal = Number(data?.total) || 0;
        const nextTotalPages = Math.max(1, Number(data?.total_pages) || 1);

        // If deleting or filtering leaves a trailing page empty while earlier rows exist,
        // clamp to the nearest valid page rather than leaving the user stranded on an empty page.
        if (nextItems.length === 0 && effectivePage > 1 && nextTotal > 0) {
          const clampedPage = Math.max(1, Math.min(effectivePage - 1, nextTotalPages));
          clamped = true;
          setTotal(nextTotal);
          setTotalPages(nextTotalPages);
          setDayClosed(closing?.status === "closed");
          setSettledBusinessDate(requestDate);
          setPage(clampedPage);
          return;
        }

        setItems(nextItems);
        setTotal(nextTotal);
        setTotalPages(nextTotalPages);
        setDayClosed(closing?.status === "closed");
        setSettledBusinessDate(requestDate);
      } catch (err) {
        if (err?.name === "AbortError") {
          return;
        }
        if (
          !isCurrentTransactionListResult({
            isMounted: mountedRef.current,
            requestSeq,
            activeSeq: listSeqRef.current,
            requestDate,
            activeDate: activeDateRef.current,
            attemptOwnerId: requestOwnerId,
            currentOwnerId: activeUserIdRef.current,
          })
        ) {
          return;
        }
        setSettledBusinessDate(requestDate);
        setError(tError(err, "transactions.loadFailed"));
        throw err;
      } finally {
        if (
          !clamped &&
          mountedRef.current &&
          requestSeq === listSeqRef.current &&
          requestDate === activeDateRef.current
        ) {
          setLoading(false);
        }
      }
    },
    [businessDate, debouncedSearch, filters, page, pageSize]
  );

  const handleRefreshAfterSave = useCallback(
    async ({ resetPage } = {}) => {
      if (resetPage) {
        setPage(1);
        await loadTransactions({ targetPage: 1 });
      } else {
        await loadTransactions();
      }
    },
    [loadTransactions]
  );

  const entry = useTransactionEntry({
    onRefreshCurrentDate: handleRefreshAfterSave,
    refreshFailureMessage: t("transactions.refreshWarning"),
  });

  useEffect(() => {
    loadTransactions().catch(() => {});
  }, [loadTransactions]);

  function applyFilterPatch(patch) {
    setPage(1);
    setFilters((prev) => {
      const { filters: nextFilters, incompatibilityNotice: notice } = resolveFilterTransition(
        prev,
        patch
      );
      setIncompatibilityNotice(notice);
      return nextFilters;
    });
  }

  function clearSearchOnly() {
    listAbortRef.current?.abort();
    setSearchInput("");
    setDebouncedSearch("");
    setPage(1);
  }

  function clearAllFilters() {
    listAbortRef.current?.abort();
    setSearchInput("");
    setDebouncedSearch("");
    setFilters(DEFAULT_TRANSACTION_FILTERS);
    setIncompatibilityNotice("");
    setPage(1);
  }

  function handleDismissFilterChip(chipKey) {
    if (chipKey === "search") {
      clearSearchOnly();
      return;
    }
    if (chipKey === "classification") {
      applyFilterPatch({ classification: "all", movementKind: "all" });
      return;
    }
    if (chipKey === "movementKind") {
      applyFilterPatch({ movementKind: "all" });
      return;
    }
    if (chipKey === "paymentMethod") {
      applyFilterPatch({ paymentMethod: "all" });
    }
  }

  async function handleViewDetails(tx) {
    setDetailTx(tx);
    setDetailError("");
    setDetailLoading(true);
    try {
      const fresh = await transactionsApi.getById(tx.id);
      setDetailTx(fresh);
    } catch (err) {
      setDetailError(tError(err, "common.loadDetailsFailed"));
    } finally {
      setDetailLoading(false);
    }
  }

  function openEditModal(tx) {
    if (renderState.dayClosed) return;
    setDetailTx(null);
    entry.openEditModal(tx, renderState.dayClosed);
  }

  function openDeleteConfirm(tx) {
    if (renderState.dayClosed) return;
    setDetailTx(null);
    setDeleteError("");
    setDeletingTx(tx);
  }

  async function handleExportCsv() {
    setExportingCsv(true);
    setExportError("");
    try {
      const params = buildTransactionListParams({
        businessDate,
        debouncedSearch,
        filters,
        page: 1,
        pageSize: 8,
      });
      delete params.page;
      delete params.page_size;
      await exportsApi.exportTransactionsCsv(params);
    } catch (err) {
      setExportError(tError(err, "errors.exportFailed"));
    } finally {
      setExportingCsv(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingTx) return;
    setDeleteLoading(true);
    setDeleteError("");
    try {
      await transactionsApi.remove(deletingTx.id);
      setDeletingTx(null);
      if (renderState.items.length === 1 && page > 1) {
        setPage((p) => Math.max(1, p - 1));
      } else {
        await loadTransactions().catch(() => {});
      }
    } catch (err) {
      setDeleteError(tError(err, "common.deleteFailed"));
    } finally {
      setDeleteLoading(false);
    }
  }

  const renderState = resolveRenderTransactionsState({
    businessDate,
    settledBusinessDate,
    items,
    total,
    totalPages,
    dayClosed,
    loading,
    error,
  });

  const secondaryFilterCount = countSecondaryFilters(filters);
  const movementLabelKeyMap = {
    [ENTRY_KINDS.BANK_WITHDRAWAL]: "transactions.classificationBankWithdrawal",
    [ENTRY_KINDS.OWNER_CONTRIBUTION]: "transactions.classificationOwnerContribution",
    [ENTRY_KINDS.BANK_DEPOSIT]: "transactions.classificationBankDeposit",
    [ENTRY_KINDS.OWNER_WITHDRAWAL]: "transactions.classificationOwnerWithdrawal",
  };
  const paymentChipLabel = (val) => {
    if (val === "cash") return t("dashboard.cashChannel");
    if (val === "card") return t("dashboard.cardChannel");
    if (val === "mobile_money") return t("dashboard.mobileMoneyChannel");
    if (val === "digital") return t("transactions.allDigital");
    return val;
  };
  const secondaryFilterChips = getSecondaryFilterChips(filters).map((chip) => ({
    ...chip,
    label:
      chip.key === "movementKind"
        ? t("transactions.filterSubtypeChip")
        : chip.key === "paymentMethod"
          ? t("transactions.filterPaymentChip")
          : chip.label,
    valueLabel:
      chip.key === "movementKind" && movementLabelKeyMap[filters.movementKind]
        ? t(movementLabelKeyMap[filters.movementKind])
        : chip.key === "paymentMethod"
          ? paymentChipLabel(filters.paymentMethod)
          : chip.valueLabel,
  }));
  const showMovementSubtypeFilter = isMovementSubtypeApplicable(filters.classification);
  const hasCategoryOrSecondaryFilters =
    filters.classification !== "all" || secondaryFilterCount > 0;
  const hasSearchOrFilters = Boolean(debouncedSearch) || hasCategoryOrSecondaryFilters;
  const onlySearchActive = Boolean(debouncedSearch) && !hasCategoryOrSecondaryFilters;

  return (
    <AppShell title={t("transactions.title")}>
      <div className="space-y-4">
        {exportError && (
          <div role="alert" className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-center justify-between gap-2">
            <span>{exportError}</span>
            <button type="button" onClick={() => setExportError("")} className="font-semibold hover:underline">
              {t("common.dismiss")}
            </button>
          </div>
        )}
        {renderState.dayClosed && (
          <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-emerald-900 font-medium">
              <Lock className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
              <span>
                {t("transactions.closedLocked", { date: formatDate(businessDate) })}
              </span>
            </div>
            <Link
              to="/closing"
              className="rounded-xl border border-emerald-300 bg-white hover:bg-emerald-50 px-3.5 py-1.5 text-xs font-semibold text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
            >
              {t("transactions.reopenLink")}
            </Link>
          </div>
        )}

        <UnresolvedTransactionBanner
          attempt={entry.unresolvedTxAttempt}
          refreshLabel={t("transactions.refreshList")}
          onRefresh={() => loadTransactions().catch(() => {})}
          onReviewAndRetry={entry.openResolveModal}
          onDismiss={() => entry.clearUnresolvedTxAttempt()}
        />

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
                loadTransactions().catch(() => {});
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("transactions.refreshList")}</span>
            </button>
          </div>
        )}

        {/* Commercial Ledger Toolbar */}
        <section
          aria-label={t("transactions.filterToolbarAria")}
          className="rounded-2xl bg-white border border-slate-200 p-3 sm:p-4 shadow-xs space-y-3"
        >
          {/* Primary Row: Search + Add Transaction */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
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
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    setDebouncedSearch(searchInput.trim());
                    setPage(1);
                  } else if (e.key === "Escape" && searchInput) {
                    e.preventDefault();
                    clearSearchOnly();
                  }
                }}
                placeholder={t("transactions.searchPlaceholder")}
                aria-label={t("transactions.searchAria")}
                className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white pl-9 pr-10 py-2 text-xs min-[360px]:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label={t("common.clearSearch")}
                  onClick={clearSearchOnly}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 h-9 w-9 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                ref={filterToggleBtnRef}
                type="button"
                aria-expanded={filtersExpanded}
                aria-controls="tx-secondary-filters"
                aria-label={
                  secondaryFilterCount > 0
                    ? t("transactions.moreFiltersActive", { count: secondaryFilterCount })
                    : t("transactions.moreFilters")
                }
                onClick={() => setFiltersExpanded((prev) => !prev)}
                className={`min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 min-[360px]:px-3.5 py-2 text-xs min-[360px]:text-sm font-medium whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                  filtersExpanded || secondaryFilterCount > 0
                    ? "border-brand-blue bg-blue-50/70 text-brand-navy"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("transactions.moreFilters")}</span>
                {secondaryFilterCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-brand-blue text-white text-xs font-semibold tabular-nums"
                  >
                    {secondaryFilterCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                disabled={exportingCsv}
                onClick={handleExportCsv}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 px-3 py-2 text-xs min-[360px]:text-sm font-medium text-slate-700 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
              >
                <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{exportingCsv ? t("common.exporting") : t("common.exportCsv")}</span>
              </button>

              <button
                type="button"
                disabled={renderState.dayClosed}
                onClick={() => entry.openCreateModal(renderState.dayClosed)}
                className="flex-1 sm:flex-initial min-h-[42px] rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-xs min-[360px]:text-sm px-3 min-[360px]:px-4 py-2 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors inline-flex items-center justify-center gap-1.5 shrink-0"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t("transactions.addTransaction")}</span>
              </button>
            </div>
          </div>

          {/* Classification Segmented Control + Single Reset */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
            <div
              role="group"
              aria-label={t("entry.classificationLabel")}
              className="grid grid-cols-2 sm:inline-flex sm:flex-wrap items-center gap-1 rounded-xl bg-slate-100/90 p-1 w-full sm:w-auto"
            >
              {PRIMARY_CLASSIFICATION_TABS.map((tab) => {
                const active = filters.classification === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => applyFilterPatch({ classification: tab.id })}
                    className={`min-h-[40px] sm:min-h-[36px] rounded-lg px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium text-center whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                      active
                        ? "bg-white text-brand-navy font-semibold shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {t(tab.labelKey)}
                  </button>
                );
              })}
            </div>

            {hasCategoryOrSecondaryFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="self-start sm:self-auto min-h-[36px] text-xs font-semibold text-brand-blue hover:text-brand-navy px-2.5 py-1.5 rounded-lg hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
              >
                {t("common.resetFilters")}
              </button>
            )}
          </div>

          {/* Expandable Secondary Filters Drawer/Panel */}
          {filtersExpanded && (
            <div
              id="tx-secondary-filters"
              className="biz-panel-reveal pt-2.5 border-t border-slate-100 space-y-2.5"
            >
              <div
                className={`grid grid-cols-1 gap-2.5 ${
                  showMovementSubtypeFilter ? "sm:grid-cols-2" : "sm:grid-cols-1 sm:max-w-xs"
                }`}
              >
                <div>
                  <label
                    htmlFor="tx-filter-payment"
                    className="block text-xs font-semibold text-slate-600 mb-1"
                  >
                    {t("transactions.paymentMethodLabel")}
                  </label>
                  <select
                    id="tx-filter-payment"
                    value={filters.paymentMethod}
                    onChange={(e) => applyFilterPatch({ paymentMethod: e.target.value })}
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15"
                  >
                    <option value="all">{t("transactions.allPaymentMethods")}</option>
                    <option value="cash">{t("dashboard.cashChannel")}</option>
                    {filters.classification !== "cash_movement" && (
                      <>
                        <option value="digital">{t("transactions.allDigital")}</option>
                        <option value="card">{t("dashboard.cardChannel")}</option>
                        <option value="mobile_money">{t("dashboard.mobileMoneyChannel")}</option>
                      </>
                    )}
                  </select>
                  {filters.classification === "cash_movement" && (
                    <p className="mt-1 text-xs text-slate-600">
                      {t("transactions.cashOnlyNote")}
                    </p>
                  )}
                </div>

                {showMovementSubtypeFilter && (
                  <div>
                    <label
                      htmlFor="tx-filter-movement-kind"
                      className="block text-xs font-semibold text-slate-600 mb-1"
                    >
                      {t("transactions.movementSubtypeLabel")}
                    </label>
                    <select
                      id="tx-filter-movement-kind"
                      value={filters.movementKind}
                      onChange={(e) => applyFilterPatch({ movementKind: e.target.value })}
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15"
                    >
                      <option value="all">{t("transactions.allMovementTypes")}</option>
                      {CASH_MOVEMENT_OPTIONS.map((opt) => (
                        <option key={opt.entryKind} value={opt.entryKind}>
                          {t(movementLabelKeyMap[opt.entryKind] || opt.shortLabel)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setFiltersExpanded(false);
                    filterToggleBtnRef.current?.focus();
                  }}
                  className="w-full sm:w-auto min-h-[40px] rounded-xl bg-brand-navy hover:bg-slate-800 px-4 py-2 text-xs sm:text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors"
                >
                  {renderState.loading
                    ? t("transactions.showResults")
                    : t("transactions.showResultsCount", { count: renderState.total })}
                </button>
              </div>
            </div>
          )}

          {incompatibilityNotice && (
            <div
              role="status"
              className="rounded-xl bg-blue-50 border border-blue-200 px-3 py-2 text-xs text-brand-navy flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2">
                <Info className="h-3.5 w-3.5 text-brand-blue shrink-0" aria-hidden="true" />
                <span>{t("transactions.incompatibilityCleared")}</span>
              </div>
              <button
                type="button"
                aria-label={t("transactions.dismissNoticeAria")}
                onClick={() => setIncompatibilityNotice("")}
                className="text-slate-600 hover:text-slate-900 p-1.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Active Secondary Filter Indicator Chips */}
          {secondaryFilterChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-xs text-slate-600 mr-1">{t("transactions.secondaryFilters")}</span>
              {secondaryFilterChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-50 border border-blue-200/80 pl-2.5 pr-1 py-0.5 text-xs font-medium text-brand-navy"
                >
                  <span>
                    <span className="text-slate-600">{chip.label}:</span> {chip.valueLabel}
                  </span>
                  <button
                    type="button"
                    aria-label={t("transactions.removeFilter", { label: chip.label })}
                    onClick={() => handleDismissFilterChip(chip.key)}
                    className="rounded p-1.5 text-slate-600 hover:text-brand-navy hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Ledger Content States */}
        {renderState.loading ? (
          <LoadingState
            message={
              renderState.isDateTransitioning
                ? t("transactions.loadingDate", { date: formatDate(businessDate) })
                : t("transactions.loading")
            }
          />
        ) : renderState.error ? (
          <ErrorState
            title={t("transactions.loadFailed")}
            description={renderState.error}
            onRetry={() => loadTransactions().catch(() => {})}
          />
        ) : renderState.items.length === 0 ? (
          hasSearchOrFilters ? (
            <EmptyState
              title={t("transactions.noMatchingTitle")}
              description={
                onlySearchActive
                  ? t("transactions.noMatchingSearch", { date: formatDate(businessDate), query: debouncedSearch })
                  : t("transactions.noMatchingFilters")
              }
              actionLabel={onlySearchActive ? t("common.clearSearch") : undefined}
              onAction={onlySearchActive ? clearSearchOnly : undefined}
            />
          ) : (
            <EmptyState
              title={t("transactions.emptyTitle", { date: formatDate(businessDate) })}
              description={
                renderState.dayClosed
                  ? t("transactions.emptyClosed")
                  : t("transactions.emptyOpen")
              }
              actionLabel={renderState.dayClosed ? undefined : `+ ${t("transactions.addTransaction")}`}
              onAction={
                renderState.dayClosed ? undefined : () => entry.openCreateModal(renderState.dayClosed)
              }
            />
          )
        ) : (
          <>
            <TransactionTable
              transactions={renderState.items}
              locked={renderState.dayClosed}
              onView={handleViewDetails}
              onEdit={openEditModal}
              onDelete={openDeleteConfirm}
            />
            <TransactionCardList
              transactions={renderState.items}
              locked={renderState.dayClosed}
              onView={handleViewDetails}
              onEdit={openEditModal}
              onDelete={openDeleteConfirm}
            />
            <PaginationBar
              page={page}
              pageSize={pageSize}
              total={renderState.total}
              totalPages={renderState.totalPages}
              onPageChange={setPage}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
            />
          </>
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
          await loadTransactions({ targetPage: 1 }).catch(() => {});
        }}
        onPreserveUnresolvedAttempt={entry.setUnresolvedTxAttemptForUser}
        onClearUnresolvedAttempt={entry.clearUnresolvedTxAttempt}
        onReviewLedger={entry.handleReviewLedger}
      />

      <TransactionDetailModal
        transaction={detailTx}
        locked={renderState.dayClosed}
        loading={detailLoading}
        error={detailError}
        onClose={() => {
          setDetailTx(null);
          setDetailError("");
        }}
        onEdit={openEditModal}
        onDelete={openDeleteConfirm}
      />

      <ConfirmDialog
        open={Boolean(deletingTx)}
        title={t("transactions.deleteConfirmTitle")}
        description={
          deletingTx
            ? t("transactions.deleteConfirmDesc", {
                description: deletingTx.description,
                amount: formatMoney(deletingTx.amount),
                time: formatTime(deletingTx.transaction_time),
              })
            : ""
        }
        confirmLabel={t("common.delete")}
        loading={deleteLoading}
        error={deleteError}
        onCancel={() => {
          setDeletingTx(null);
          setDeleteError("");
        }}
        onConfirm={handleConfirmDelete}
      />
    </AppShell>
  );
}

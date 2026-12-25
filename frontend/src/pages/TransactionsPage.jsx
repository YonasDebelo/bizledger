import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Lock, Plus, RefreshCw, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { authApi } from "../api/authApi";
import { getCookie } from "../api/client";
import { closingsApi } from "../api/closingsApi";
import { transactionsApi } from "../api/transactionsApi";
import ConfirmDialog from "../components/common/ConfirmDialog";
import PaginationBar from "../components/common/PaginationBar";
import { EmptyState, ErrorState, LoadingState } from "../components/common/StateFeedback";
import AppShell from "../components/layout/AppShell";
import TransactionCardList from "../components/transactions/TransactionCardList";
import TransactionDetailModal from "../components/transactions/TransactionDetailModal";
import TransactionModal from "../components/transactions/TransactionModal";
import TransactionTable from "../components/transactions/TransactionTable";
import { useAuth } from "../context/AuthContext";
import { useBusinessDate } from "../context/DateContext";
import { CASH_MOVEMENT_OPTIONS } from "../utils/transactionClassification";
import { formatBusinessDate, formatCurrency } from "../utils/formatters";
import {
  executeSessionPinnedCreation,
  getAttemptClassificationLabel,
  isAttemptOwnedByCurrentUser,
} from "../utils/transactionSubmission";

export default function TransactionsPage() {
  const {
    user,
    refreshUser,
    unresolvedTxAttempt,
    setUnresolvedTxAttemptForUser,
    clearUnresolvedTxAttempt,
  } = useAuth();
  const { businessDate, setBusinessDate } = useBusinessDate();

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [entryScope, setEntryScope] = useState("all");
  const [entryKind, setEntryKind] = useState("all");
  const [paymentFilter, setPaymentFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(8);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [dayClosed, setDayClosed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Modal states
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState(null);
  const [resolvingUnresolved, setResolvingUnresolved] = useState(false);

  const [detailTx, setDetailTx] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [deletingTx, setDeletingTx] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [refreshWarning, setRefreshWarning] = useState("");

  const mountedRef = useRef(true);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;
  const listSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    listSeqRef.current += 1;
    setModalOpen(false);
    setEditingTx(null);
    setResolvingUnresolved(false);
    setDetailTx(null);
    setDeletingTx(null);
    setRefreshWarning("");
  }, [user?.id]);

  useEffect(() => {
    if (!unresolvedTxAttempt) return undefined;
    function handleBeforeUnload(event) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [unresolvedTxAttempt]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [businessDate]);

  const loadTransactions = useCallback(
    async ({ targetPage } = {}) => {
      const effectivePage = typeof targetPage === "number" ? targetPage : page;
      const requestSeq = ++listSeqRef.current;
      const requestOwnerId = activeUserIdRef.current;
      setLoading(true);
      setError("");
      setRefreshWarning("");
      try {
        const params = {
          business_date: businessDate,
          page: effectivePage,
          page_size: pageSize,
        };
        if (debouncedSearch) params.search = debouncedSearch;
        if (entryScope !== "all") params.entry_scope = entryScope;
        if (entryKind !== "all") params.entry_kind = entryKind;
        if (typeFilter !== "all") params.type = typeFilter;
        if (paymentFilter === "digital") {
          params.digital_only = true;
        } else if (paymentFilter !== "all") {
          params.payment_method = paymentFilter;
        }

        const [data, closing] = await Promise.all([
          transactionsApi.list(params),
          closingsApi.getByDate(businessDate),
        ]);
        if (
          !mountedRef.current ||
          requestSeq !== listSeqRef.current ||
          !isAttemptOwnedByCurrentUser({
            attemptOwnerId: requestOwnerId,
            currentOwnerId: activeUserIdRef.current,
          })
        ) {
          return;
        }
        setItems(data.items || []);
        setTotal(data.total || 0);
        setTotalPages(data.total_pages || 1);
        setDayClosed(closing?.status === "closed");
      } catch (err) {
        if (
          !mountedRef.current ||
          requestSeq !== listSeqRef.current ||
          !isAttemptOwnedByCurrentUser({
            attemptOwnerId: requestOwnerId,
            currentOwnerId: activeUserIdRef.current,
          })
        ) {
          return;
        }
        setError(err.message || "Failed to load transactions.");
        throw err;
      } finally {
        if (mountedRef.current && requestSeq === listSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [businessDate, debouncedSearch, typeFilter, entryScope, entryKind, paymentFilter, page, pageSize]
  );

  useEffect(() => {
    loadTransactions().catch(() => {});
  }, [loadTransactions]);

  function clearAllFilters() {
    setSearchInput("");
    setDebouncedSearch("");
    setTypeFilter("all");
    setEntryScope("all");
    setEntryKind("all");
    setPaymentFilter("all");
    setPage(1);
  }

  function handleQuickChip(chip) {
    setPage(1);
    if (chip === "all") {
      setTypeFilter("all");
      setEntryScope("all");
      setEntryKind("all");
      setPaymentFilter("all");
      return;
    }
    if (chip === "cash_movement") {
      const enabling = entryScope !== "cash_movement";
      setEntryKind("all");
      setEntryScope(enabling ? "cash_movement" : "all");
      if (enabling) {
        setTypeFilter("all");
        setPaymentFilter((prev) => (prev === "cash" || prev === "all" ? prev : "all"));
      }
      return;
    }
    if (chip === "cash") {
      setPaymentFilter((prev) => (prev === "cash" ? "all" : "cash"));
      return;
    }
    setTypeFilter((prev) => {
      const next = prev === chip ? "all" : chip;
      if (next !== "all" && (entryScope === "cash_movement" || entryKind !== "all")) {
        setEntryScope("all");
        setEntryKind("all");
      }
      return next;
    });
  }

  function handleDigitalDropdownChange(value) {
    setPage(1);
    setPaymentFilter(value);
    if (value !== "all" && (entryScope === "cash_movement" || entryKind !== "all")) {
      setEntryScope("all");
      setEntryKind("all");
    }
  }

  function handleClassificationFilterChange(value) {
    setPage(1);
    if (value === "all") {
      setEntryScope("all");
      setEntryKind("all");
      return;
    }
    if (value === "scope:operating") {
      setEntryScope("operating");
      setEntryKind("all");
      return;
    }
    if (value === "scope:cash_movement") {
      setEntryScope("cash_movement");
      setEntryKind("all");
      setTypeFilter("all");
      setPaymentFilter((prev) => (prev === "cash" || prev === "all" ? prev : "all"));
      return;
    }
    if (value.startsWith("kind:")) {
      const nextKind = value.slice(5);
      setEntryScope("all");
      setEntryKind(nextKind);
      setTypeFilter("all");
      setPaymentFilter((prev) => (prev === "cash" || prev === "all" ? prev : "all"));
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
      setDetailError(err.message || "Unable to load transaction details.");
    } finally {
      setDetailLoading(false);
    }
  }

  function openCreateModal() {
    if (dayClosed) return;
    setEditingTx(null);
    setResolvingUnresolved(false);
    setModalOpen(true);
  }

  function openResolveModal() {
    if (!unresolvedTxAttempt) return;
    setEditingTx(null);
    setResolvingUnresolved(true);
    setModalOpen(true);
  }

  function openEditModal(tx) {
    if (dayClosed) return;
    setDetailTx(null);
    setResolvingUnresolved(false);
    setEditingTx(tx);
    setModalOpen(true);
  }

  function openDeleteConfirm(tx) {
    if (dayClosed) return;
    setDetailTx(null);
    setDeleteError("");
    setDeletingTx(tx);
  }

  async function handleSaveTransaction(payload, options = {}) {
    const requestOwnerId = activeUserIdRef.current;
    if (editingTx) {
      const updated = await transactionsApi.update(editingTx.id, payload);
      if (
        !mountedRef.current ||
        !isAttemptOwnedByCurrentUser({
          attemptOwnerId: requestOwnerId,
          currentOwnerId: activeUserIdRef.current,
        })
      ) {
        return;
      }
      if (updated.business_date !== businessDate) {
        setBusinessDate(updated.business_date);
      } else {
        try {
          await loadTransactions();
        } catch {
          if (mountedRef.current) {
            setRefreshWarning(
              "Your changes were saved, but we couldn't refresh the list. Refresh to view them."
            );
          }
        }
      }
      return;
    }

    const created = await executeSessionPinnedCreation({
      requestOwnerId,
      readCsrfToken: () => getCookie("csrf_token"),
      getMe: () => authApi.getMe(),
      createTransaction: ({ csrfToken }) =>
        transactionsApi.create(payload, {
          idempotencyKey: options.idempotencyKey,
          csrfToken,
        }),
      onSessionChanged: async () => {
        clearUnresolvedTxAttempt();
        await refreshUser();
      },
    });
    if (
      !mountedRef.current ||
      !isAttemptOwnedByCurrentUser({
        attemptOwnerId: requestOwnerId,
        currentOwnerId: activeUserIdRef.current,
      })
    ) {
      return;
    }
    clearUnresolvedTxAttempt(options.idempotencyKey);
    if (unresolvedTxAttempt?.idempotencyKey === options.idempotencyKey) {
      setResolvingUnresolved(false);
    }
    setRefreshWarning("");
    if (created.business_date !== businessDate) {
      setBusinessDate(created.business_date);
    } else {
      setPage(1);
      try {
        await loadTransactions({ targetPage: 1 });
      } catch {
        if (mountedRef.current) {
          setRefreshWarning(
            "Your transaction was saved, but we couldn't refresh the list. Refresh to view it."
          );
        }
      }
    }
  }

  function handleReviewLedger() {
    setModalOpen(false);
    setEditingTx(null);
    setResolvingUnresolved(false);
    loadTransactions().catch(() => {});
  }

  async function handleConfirmDelete() {
    if (!deletingTx) return;
    setDeleteLoading(true);
    setDeleteError("");
    try {
      await transactionsApi.remove(deletingTx.id);
      setDeletingTx(null);
      if (items.length === 1 && page > 1) {
        setPage((p) => p - 1);
      } else {
        await loadTransactions().catch(() => {});
      }
    } catch (err) {
      setDeleteError(err.message || "Failed to delete transaction.");
    } finally {
      setDeleteLoading(false);
    }
  }

  const hasActiveFilters =
    Boolean(debouncedSearch) ||
    typeFilter !== "all" ||
    entryScope !== "all" ||
    entryKind !== "all" ||
    paymentFilter !== "all";

  const classificationDropdownValue =
    entryKind !== "all"
      ? `kind:${entryKind}`
      : entryScope !== "all"
      ? `scope:${entryScope}`
      : "all";

  const dropdownValue =
    paymentFilter === "digital" || paymentFilter === "card" || paymentFilter === "mobile_money"
      ? paymentFilter
      : "all";

  return (
    <AppShell title="Transactions">
      <div className="space-y-4">
        {dayClosed && (
          <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-emerald-900 font-medium">
              <Lock className="h-4 w-4 text-emerald-700 shrink-0" />
              <span>
                {formatBusinessDate(businessDate)} is closed. Transactions are locked.
              </span>
            </div>
            <Link
              to="/closing"
              className="rounded-xl border border-emerald-300 bg-white hover:bg-emerald-50 px-3.5 py-1.5 text-xs font-semibold text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
            >
              Reopen in Daily closing
            </Link>
          </div>
        )}

        {unresolvedTxAttempt && (
          <div
            role="alert"
            className="rounded-2xl bg-amber-50 border border-amber-300 px-4 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 text-sm text-amber-950">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold">
                  Pending {getAttemptClassificationLabel(unresolvedTxAttempt.snapshot).toLowerCase()}{" "}
                  check ({formatCurrency(unresolvedTxAttempt.snapshot.amount)} —{" "}
                  {unresolvedTxAttempt.snapshot.description})
                </p>
                <p className="text-xs text-amber-900 mt-0.5">
                  We couldn&apos;t confirm whether this transaction from{" "}
                  {formatBusinessDate(unresolvedTxAttempt.snapshot.business_date)} was saved. Do not
                  re-enter it as a new transaction—refresh the list, retry saving, or clear this
                  notice only after confirming it is already recorded.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => loadTransactions().catch(() => {})}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/50 px-3 py-1.5 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Refresh list</span>
              </button>
              <button
                type="button"
                onClick={openResolveModal}
                className="rounded-xl bg-brand-blue hover:bg-brand-blueHover px-3.5 py-1.5 text-xs font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
              >
                Review &amp; retry
              </button>
              <button
                type="button"
                onClick={() => clearUnresolvedTxAttempt()}
                className="rounded-xl border border-amber-300 bg-transparent hover:bg-amber-100/70 px-3 py-1.5 text-xs font-medium text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
              >
                Dismiss notice
              </button>
            </div>
          </div>
        )}

        {refreshWarning && (
          <div
            role="alert"
            className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 text-sm text-amber-900 font-medium">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
              <span>{refreshWarning}</span>
            </div>
            <button
              type="button"
              onClick={() => loadTransactions().catch(() => {})}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Refresh list</span>
            </button>
          </div>
        )}

        {/* Filter & Action Toolbar matching Pages 2 & 12 */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search transactions..."
                aria-label="Search transactions"
                className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15"
              />
            </div>

            <button
              type="button"
              aria-pressed={
                typeFilter === "all" &&
                entryScope === "all" &&
                entryKind === "all" &&
                paymentFilter === "all"
              }
              onClick={() => handleQuickChip("all")}
              className={`rounded-xl px-3.5 py-2 text-sm font-medium border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                typeFilter === "all" &&
                entryScope === "all" &&
                entryKind === "all" &&
                paymentFilter === "all"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={typeFilter === "income"}
              onClick={() => handleQuickChip("income")}
              className={`rounded-xl px-3.5 py-2 text-sm font-medium border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                typeFilter === "income"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Income
            </button>
            <button
              type="button"
              aria-pressed={typeFilter === "expense"}
              onClick={() => handleQuickChip("expense")}
              className={`rounded-xl px-3.5 py-2 text-sm font-medium border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                typeFilter === "expense"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Expenses
            </button>
            <button
              type="button"
              aria-pressed={entryScope === "cash_movement"}
              onClick={() => handleQuickChip("cash_movement")}
              className={`rounded-xl px-3.5 py-2 text-sm font-medium border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                entryScope === "cash_movement"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Cash movements
            </button>
            <button
              type="button"
              aria-pressed={paymentFilter === "cash"}
              onClick={() => handleQuickChip("cash")}
              className={`rounded-xl px-3.5 py-2 text-sm font-medium border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                paymentFilter === "cash"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Cash
            </button>

            <select
              aria-label="Entry classification filter"
              value={classificationDropdownValue}
              onChange={(e) => handleClassificationFilterChange(e.target.value)}
              className={`rounded-xl border px-3 py-2 text-sm font-medium focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15 ${
                classificationDropdownValue !== "all"
                  ? "border-brand-blue bg-blue-50/50 text-brand-navy"
                  : "border-slate-200 bg-white text-slate-700"
              }`}
            >
              <option value="all">All entry types</option>
              <option value="scope:operating">Operating only</option>
              <option value="scope:cash_movement">All cash movements</option>
              {CASH_MOVEMENT_OPTIONS.map((opt) => (
                <option key={opt.entryKind} value={`kind:${opt.entryKind}`}>
                  {opt.shortLabel}
                </option>
              ))}
            </select>

            <select
              aria-label="Digital payment filter"
              value={dropdownValue}
              onChange={(e) => handleDigitalDropdownChange(e.target.value)}
              className={`rounded-xl border px-3 py-2 text-sm font-medium focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/15 ${
                dropdownValue !== "all"
                  ? "border-brand-blue bg-blue-50/50 text-brand-navy"
                  : "border-slate-200 bg-white text-slate-700"
              }`}
            >
              <option value="all">Mobile payments</option>
              <option value="digital">All digital (Card &amp; Mobile Money)</option>
              <option value="card">Card</option>
              <option value="mobile_money">Mobile Money</option>
            </select>
          </div>

          <button
            type="button"
            disabled={dayClosed}
            onClick={openCreateModal}
            className="w-full lg:w-auto rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-sm px-4 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors inline-flex items-center justify-center gap-1.5 shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add transaction</span>
          </button>
        </div>

        {/* Ledger Content States */}
        {loading ? (
          <LoadingState message="Loading transactions..." />
        ) : error ? (
          <ErrorState
            title="Failed to load data"
            description={error}
            onRetry={() => loadTransactions().catch(() => {})}
          />
        ) : items.length === 0 ? (
          hasActiveFilters ? (
            <EmptyState
              title="No transactions found"
              description="Try adjusting your filters."
              actionLabel="Clear filters"
              onAction={clearAllFilters}
            />
          ) : (
            <EmptyState
              title={`No transactions on ${formatBusinessDate(businessDate)}`}
              description={
                dayClosed
                  ? "This business day is closed with no transactions."
                  : "Record your first income, expense, or cash movement entry for this business date."
              }
              actionLabel={dayClosed ? undefined : "+ Add transaction"}
              onAction={dayClosed ? undefined : openCreateModal}
            />
          )
        ) : (
          <>
            <TransactionTable
              transactions={items}
              locked={dayClosed}
              onView={handleViewDetails}
              onEdit={openEditModal}
              onDelete={openDeleteConfirm}
            />
            <TransactionCardList
              transactions={items}
              locked={dayClosed}
              onView={handleViewDetails}
              onEdit={openEditModal}
              onDelete={openDeleteConfirm}
            />
            <PaginationBar
              page={page}
              pageSize={pageSize}
              total={total}
              totalPages={totalPages}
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
        open={modalOpen}
        initialTransaction={editingTx}
        unresolvedAttempt={resolvingUnresolved ? unresolvedTxAttempt : null}
        defaultBusinessDate={businessDate}
        onClose={() => {
          setModalOpen(false);
          setEditingTx(null);
          setResolvingUnresolved(false);
        }}
        onSave={handleSaveTransaction}
        onPreserveUnresolvedAttempt={setUnresolvedTxAttemptForUser}
        onClearUnresolvedAttempt={clearUnresolvedTxAttempt}
        onReviewLedger={handleReviewLedger}
      />

      <TransactionDetailModal
        transaction={detailTx}
        locked={dayClosed}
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
        title="Delete transaction?"
        description={
          deletingTx
            ? `This will permanently remove "${deletingTx.description}" (${formatCurrency(deletingTx.amount)}).`
            : ""
        }
        confirmLabel="Delete"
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

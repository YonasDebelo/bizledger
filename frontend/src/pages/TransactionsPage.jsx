import { useCallback, useEffect, useState } from "react";
import { Lock, Plus, Search } from "lucide-react";
import { Link } from "react-router-dom";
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
import { useBusinessDate } from "../context/DateContext";
import { formatBusinessDate, formatCurrency } from "../utils/formatters";

export default function TransactionsPage() {
  const { businessDate, setBusinessDate } = useBusinessDate();

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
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

  const [detailTx, setDetailTx] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [deletingTx, setDeletingTx] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");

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

  const loadTransactions = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = {
        business_date: businessDate,
        page,
        page_size: pageSize,
      };
      if (debouncedSearch) params.search = debouncedSearch;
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
      setItems(data.items || []);
      setTotal(data.total || 0);
      setTotalPages(data.total_pages || 1);
      setDayClosed(closing?.status === "closed");
    } catch (err) {
      setError(err.message || "Failed to load transactions.");
    } finally {
      setLoading(false);
    }
  }, [businessDate, debouncedSearch, typeFilter, paymentFilter, page, pageSize]);

  useEffect(() => {
    loadTransactions();
  }, [loadTransactions]);

  function clearAllFilters() {
    setSearchInput("");
    setDebouncedSearch("");
    setTypeFilter("all");
    setPaymentFilter("all");
    setPage(1);
  }

  function handleQuickChip(chip) {
    setPage(1);
    if (chip === "all") {
      setTypeFilter("all");
      setPaymentFilter("all");
      return;
    }
    if (chip === "cash") {
      setPaymentFilter((prev) => (prev === "cash" ? "all" : "cash"));
      return;
    }
    setTypeFilter((prev) => (prev === chip ? "all" : chip));
  }

  function handleDigitalDropdownChange(value) {
    setPage(1);
    setPaymentFilter(value);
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
    setModalOpen(true);
  }

  function openEditModal(tx) {
    if (dayClosed) return;
    setDetailTx(null);
    setEditingTx(tx);
    setModalOpen(true);
  }

  function openDeleteConfirm(tx) {
    if (dayClosed) return;
    setDetailTx(null);
    setDeleteError("");
    setDeletingTx(tx);
  }

  async function handleSaveTransaction(payload) {
    if (editingTx) {
      const updated = await transactionsApi.update(editingTx.id, payload);
      if (updated.business_date !== businessDate) {
        setBusinessDate(updated.business_date);
      } else {
        await loadTransactions();
      }
      return;
    }

    const created = await transactionsApi.create(payload);
    if (created.business_date !== businessDate) {
      setBusinessDate(created.business_date);
    } else {
      setPage(1);
      await loadTransactions();
    }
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
        await loadTransactions();
      }
    } catch (err) {
      setDeleteError(err.message || "Failed to delete transaction.");
    } finally {
      setDeleteLoading(false);
    }
  }

  const hasActiveFilters =
    Boolean(debouncedSearch) || typeFilter !== "all" || paymentFilter !== "all";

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
              aria-pressed={typeFilter === "all" && paymentFilter === "all"}
              onClick={() => handleQuickChip("all")}
              className={`rounded-xl px-3.5 py-2 text-sm font-medium border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                typeFilter === "all" && paymentFilter === "all"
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
            onRetry={loadTransactions}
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
                  : "Record your first income or expense entry for this business date."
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
        defaultBusinessDate={businessDate}
        onClose={() => {
          setModalOpen(false);
          setEditingTx(null);
        }}
        onSave={handleSaveTransaction}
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

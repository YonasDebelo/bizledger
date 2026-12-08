import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, Pencil } from "lucide-react";
import { closingsApi } from "../api/closingsApi";
import ClosingSummaryModal from "../components/closing/ClosingSummaryModal";
import ConfirmDialog from "../components/common/ConfirmDialog";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import AppShell from "../components/layout/AppShell";
import { useBusinessDate } from "../context/DateContext";
import { CURRENCY_CODE, formatBusinessDate, formatCurrency } from "../utils/formatters";
import {
  getOpeningBalanceProvenanceLabel,
  getOpeningCashMismatchAdvisory,
} from "../utils/closingDisplay";
import { computeDifferencePreview } from "../utils/reconciliationPreview";

const AMOUNT_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

function DifferenceBadge({ status }) {
  if (!status) return null;
  if (status === "shortfall") {
    return (
      <span className="inline-flex items-center rounded-md bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700">
        Shortfall
      </span>
    );
  }
  if (status === "overage") {
    return (
      <span className="inline-flex items-center rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
        Overage
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
      Balanced
    </span>
  );
}

export default function DailyClosingPage() {
  const { businessDate, setBusinessDate } = useBusinessDate();

  const [closing, setClosing] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [editingOpening, setEditingOpening] = useState(false);
  const [openingInput, setOpeningInput] = useState("");
  const [openingError, setOpeningError] = useState("");
  const [savingOpening, setSavingOpening] = useState(false);

  const [countedInput, setCountedInput] = useState("");
  const [countedError, setCountedError] = useState("");
  const [actionError, setActionError] = useState("");
  const [savingCount, setSavingCount] = useState(false);
  const [closingDay, setClosingDay] = useState(false);

  const [summaryModalOpen, setSummaryModalOpen] = useState(false);
  const [reopenConfirmOpen, setReopenConfirmOpen] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState("");

  const syncFormFromClosing = useCallback((data) => {
    setClosing(data);
    setOpeningInput(data.opening_cash ?? "");
    setEditingOpening(data.status === "open" && data.opening_cash === null);
    setCountedInput(data.counted_cash ?? "");
    setOpeningError("");
    setCountedError("");
    setActionError("");
  }, []);

  const loadClosing = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await closingsApi.getByDate(businessDate);
      syncFormFromClosing(data);
    } catch (err) {
      setError(err.message || "Failed to load daily closing data.");
    } finally {
      setLoading(false);
    }
  }, [businessDate, syncFormFromClosing]);

  useEffect(() => {
    loadClosing();
  }, [loadClosing]);

  const isClosed = closing?.status === "closed";

  async function handleSaveOpeningCash(event) {
    event.preventDefault();
    setOpeningError("");
    setActionError("");
    const trimmed = openingInput.trim();
    if (!AMOUNT_REGEX.test(trimmed)) {
      setOpeningError("Enter a valid non-negative amount (up to 2 decimal places).");
      return;
    }

    setSavingOpening(true);
    try {
      const updated = await closingsApi.setOpeningCash(businessDate, trimmed);
      syncFormFromClosing(updated);
      setEditingOpening(false);
    } catch (err) {
      setOpeningError(err.message || "Unable to save opening cash.");
    } finally {
      setSavingOpening(false);
    }
  }

  function validateCountAndOpening() {
    let valid = true;
    setCountedError("");
    setOpeningError("");
    setActionError("");

    const trimmedCount = countedInput.trim();
    if (!AMOUNT_REGEX.test(trimmedCount)) {
      setCountedError("Enter the actual cash counted (0.00 or higher, max 2 decimals).");
      valid = false;
    }

    let explicitOpening = null;
    if (closing?.opening_cash === null || editingOpening) {
      const trimmedOpen = openingInput.trim();
      if (!AMOUNT_REGEX.test(trimmedOpen)) {
        setOpeningError("Enter a valid opening cash balance first.");
        valid = false;
      } else {
        explicitOpening = trimmedOpen;
      }
    }

    return { valid, counted: trimmedCount, explicitOpening };
  }

  async function handleSaveCountedDraft() {
    const { valid, counted, explicitOpening } = validateCountAndOpening();
    if (!valid) return;

    setSavingCount(true);
    try {
      const updated = await closingsApi.setCountedCash(businessDate, counted, explicitOpening);
      syncFormFromClosing(updated);
    } catch (err) {
      setActionError(err.message || "Unable to save counted cash.");
    } finally {
      setSavingCount(false);
    }
  }

  async function handleConfirmClose(event) {
    event.preventDefault();
    const { valid, counted, explicitOpening } = validateCountAndOpening();
    if (!valid) return;

    setClosingDay(true);
    try {
      const closed = await closingsApi.closeDay(businessDate, counted, explicitOpening);
      syncFormFromClosing(closed);
      setSummaryModalOpen(true);
    } catch (err) {
      setActionError(err.message || "Unable to close business day.");
    } finally {
      setClosingDay(false);
    }
  }

  async function handleConfirmReopen() {
    setReopening(true);
    setReopenError("");
    try {
      const reopened = await closingsApi.reopenDay(businessDate);
      syncFormFromClosing(reopened);
      setReopenConfirmOpen(false);
      setSummaryModalOpen(false);
    } catch (err) {
      setReopenError(err.message || "Unable to reopen business day.");
    } finally {
      setReopening(false);
    }
  }

  const livePreview =
    !isClosed && closing?.expected_cash !== null
      ? computeDifferencePreview(countedInput, closing?.expected_cash)
      : null;

  const displayedDifference = isClosed
    ? closing?.difference
    : livePreview
      ? livePreview.difference
      : closing?.difference ?? null;

  const displayedDifferenceStatus = isClosed
    ? closing?.difference_status
    : livePreview
      ? livePreview.status
      : closing?.difference_status ?? null;

  const isShortfall = displayedDifferenceStatus === "shortfall";
  const isOverage = displayedDifferenceStatus === "overage";
  const provenanceLabel = getOpeningBalanceProvenanceLabel(closing);
  const mismatchAdvisory = getOpeningCashMismatchAdvisory(closing);

  return (
    <AppShell title="Daily closing">
      {loading ? (
        <LoadingState message="Loading daily closing details..." />
      ) : error ? (
        <ErrorState title="Failed to load data" description={error} onRetry={loadClosing} />
      ) : (
        closing && (
          <div className="max-w-xl mx-auto space-y-4">
            {/* Closed Day Banner matching Page 5 */}
            {isClosed && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-medium text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                  <span>
                    {formatBusinessDate(closing.business_date)} is closed. Transactions are locked.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSummaryModalOpen(true)}
                    className="rounded-xl border border-emerald-300 bg-white hover:bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                  >
                    View summary
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReopenError("");
                      setReopenConfirmOpen(true);
                    }}
                    className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                  >
                    Reopen day
                  </button>
                </div>
              </div>
            )}

            {/* Opening Cash Rule Guidance Banners */}
            {!isClosed && closing.opening_cash_status === "previous_day_open" && (
              <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-amber-900">
                  <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">
                      Previous recorded day ({formatBusinessDate(closing.previous_open_date)}) is
                      still open
                    </p>
                    <p className="mt-0.5">
                      Close that day first to carry forward its counted cash, or enter today&apos;s
                      opening cash explicitly below.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setBusinessDate(closing.previous_open_date)}
                  className="rounded-xl border border-amber-300 bg-white hover:bg-amber-100/50 px-3 py-1.5 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                >
                  Open {formatBusinessDate(closing.previous_open_date)}
                </button>
              </div>
            )}

            {!isClosed && closing.opening_cash_status === "first_day" && (
              <div className="rounded-2xl bg-blue-50 border border-blue-100 px-4 py-3 flex items-start gap-2.5 text-xs text-brand-navy">
                <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  This is your first recorded business day. Enter your starting drawer opening cash
                  to begin reconciliation.
                </span>
              </div>
            )}

            {/* Non-blocking Historical Opening-Balance Advisory */}
            {mismatchAdvisory && (
              <div
                role="note"
                className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3.5 flex items-start gap-2.5 text-xs text-amber-900"
              >
                <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-semibold">{mismatchAdvisory.title}</p>
                  <p className="mt-0.5">{mismatchAdvisory.message}</p>
                </div>
              </div>
            )}

            {/* Single Live Reconciliation Card matching Pages 3 & 13 */}
            <div className="rounded-2xl bg-white border border-slate-200 shadow-xs p-5 sm:p-6 space-y-5">
              {/* Opening Cash Row */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-sm text-slate-700">Opening cash</span>
                    {provenanceLabel && (
                      <p className="text-xs text-slate-600">{provenanceLabel}</p>
                    )}
                  </div>

                  {!editingOpening ? (
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {closing.opening_cash !== null
                          ? formatCurrency(closing.opening_cash)
                          : "Not set"}
                      </span>
                      {!isClosed && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpeningInput(closing.opening_cash ?? "");
                            setEditingOpening(true);
                          }}
                          aria-label="Edit opening cash"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-brand-blue hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>

                {editingOpening && !isClosed && (
                  <form onSubmit={handleSaveOpeningCash} className="space-y-2">
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">
                          {CURRENCY_CODE}
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label="Opening cash amount"
                          aria-invalid={Boolean(openingError)}
                          aria-describedby={openingError ? "opening-cash-error" : undefined}
                          value={openingInput}
                          onChange={(e) => {
                            setOpeningInput(e.target.value);
                            if (openingError) setOpeningError("");
                          }}
                          placeholder="0.00"
                          className={`w-full rounded-xl border pl-12 pr-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                            openingError
                              ? "border-red-500 focus:border-red-500"
                              : "border-slate-300 focus:border-brand-blue"
                          }`}
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={savingOpening}
                        className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 inline-flex items-center gap-1.5"
                      >
                        {savingOpening && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>Save</span>
                      </button>
                      {closing.opening_cash !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpeningInput(closing.opening_cash ?? "");
                            setOpeningError("");
                            setEditingOpening(false);
                          }}
                          className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                    {openingError && (
                      <p id="opening-cash-error" role="alert" className="text-xs text-red-600">
                        {openingError}
                      </p>
                    )}
                  </form>
                )}

                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">Cash income</span>
                  <span className="font-semibold text-emerald-700">
                    + {formatCurrency(closing.cash_income)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">Cash expenses</span>
                  <span className="font-semibold text-red-600">
                    − {formatCurrency(closing.cash_expenses)}
                  </span>
                </div>
              </div>

              {/* Expected Cash (A) */}
              <div className="pt-4 border-t border-slate-200 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-base font-bold text-slate-900">Expected cash (A)</span>
                  <span className="text-xl font-bold text-brand-blue">
                    {closing.expected_cash !== null ? formatCurrency(closing.expected_cash) : "—"}
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  A = Opening cash + Cash income − Cash expenses
                </p>
              </div>

              {/* Counted Cash (B) & Confirm Closing Form */}
              <form onSubmit={handleConfirmClose} noValidate className="pt-4 border-t border-slate-200 space-y-4">
                <div className="space-y-1.5">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <label htmlFor="counted-cash" className="text-sm font-medium text-slate-800">
                      Counted cash (B)
                    </label>
                    <div className="relative sm:w-52">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500">
                        {CURRENCY_CODE}
                      </span>
                      <input
                        id="counted-cash"
                        type="text"
                        inputMode="decimal"
                        disabled={isClosed}
                        aria-invalid={Boolean(countedError)}
                        aria-describedby={
                          countedError ? "counted-cash-hint counted-cash-error" : "counted-cash-hint"
                        }
                        value={countedInput}
                        onChange={(e) => {
                          setCountedInput(e.target.value);
                          if (countedError) setCountedError("");
                        }}
                        placeholder="0.00"
                        className={`w-full rounded-xl border pl-12 pr-3.5 py-2 text-sm font-semibold text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                          countedError
                            ? "border-red-500 focus:border-red-500"
                            : "border-slate-300 focus:border-brand-blue"
                        }`}
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <p id="counted-cash-hint" className="text-xs text-brand-blue">
                      Enter the actual cash counted
                    </p>
                    {!isClosed && (
                      <button
                        type="button"
                        disabled={savingCount || closingDay}
                        onClick={handleSaveCountedDraft}
                        className="text-xs font-semibold text-slate-700 hover:text-brand-blue underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue disabled:opacity-50"
                      >
                        {savingCount ? "Saving count..." : "Save count draft"}
                      </button>
                    )}
                  </div>
                  {countedError && (
                    <p id="counted-cash-error" role="alert" className="text-xs text-red-600">
                      {countedError}
                    </p>
                  )}
                </div>

                {/* Difference (B - A) */}
                <div className="pt-4 border-t border-slate-200 space-y-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-bold text-slate-900">Difference (B − A)</span>
                    <div className="text-right space-y-1">
                      <p
                        className={`text-lg font-bold ${
                          isShortfall
                            ? "text-red-600"
                            : isOverage
                              ? "text-emerald-700"
                              : "text-slate-900"
                        }`}
                      >
                        {displayedDifference !== null ? formatCurrency(displayedDifference) : "—"}
                      </p>
                      <DifferenceBadge status={displayedDifferenceStatus} />
                    </div>
                  </div>
                  <p className="text-xs text-slate-600">B − A = Counted cash − Expected cash</p>
                </div>

                {/* Digital Payments Info Box matching Page 3 */}
                <div className="rounded-xl bg-blue-50 border border-blue-100 px-4 py-3 flex items-start gap-2.5 text-xs text-brand-navy">
                  <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Only cash transactions affect physical cash.</p>
                    <p className="text-slate-600">
                      Card ({formatCurrency(closing.card_income)} in /{" "}
                      {formatCurrency(closing.card_expenses)} out) and Mobile Money (
                      {formatCurrency(closing.mobile_money_income)} in /{" "}
                      {formatCurrency(closing.mobile_money_expenses)} out) do not impact cash in
                      hand.
                    </p>
                  </div>
                </div>

                {actionError && (
                  <p
                    role="alert"
                    className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700"
                  >
                    {actionError}
                  </p>
                )}

                {isClosed ? (
                  <button
                    type="button"
                    onClick={() => setSummaryModalOpen(true)}
                    className="w-full rounded-xl bg-brand-blue hover:bg-brand-blueHover text-white font-semibold text-sm py-3 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors"
                  >
                    View closing summary
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={closingDay}
                    className="w-full rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 text-white font-semibold text-sm py-3 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors inline-flex items-center justify-center gap-2"
                  >
                    {closingDay && <Loader2 className="h-4 w-4 animate-spin" />}
                    <span>Confirm daily closing</span>
                  </button>
                )}
              </form>
            </div>
          </div>
        )
      )}

      <ClosingSummaryModal
        open={summaryModalOpen}
        closing={closing}
        onClose={() => setSummaryModalOpen(false)}
        onRequestReopen={() => {
          setReopenError("");
          setReopenConfirmOpen(true);
        }}
      />

      <ConfirmDialog
        open={reopenConfirmOpen}
        title="Reopen business day?"
        description={`Reopening ${formatBusinessDate(businessDate)} will unlock transactions and clear the current closing snapshot. You will need to close the day again after making corrections.`}
        confirmLabel="Reopen day"
        loading={reopening}
        error={reopenError}
        onCancel={() => {
          setReopenConfirmOpen(false);
          setReopenError("");
        }}
        onConfirm={handleConfirmReopen}
      />
    </AppShell>
  );
}

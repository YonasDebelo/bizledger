import { useCallback, useEffect, useRef, useState } from "react";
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
import {
  buildClosingFormState,
  buildDateResetState,
  buildOpeningSaveState,
  canSubmitClosingMutation,
  isCurrentMutationResult,
  isCurrentReadResult,
  isMatchingBusinessDateResponse,
  resolveRenderClosingState,
} from "../utils/closingState";
import { computeClosingPreview } from "../utils/reconciliationPreview";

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
  const [settledBusinessDate, setSettledBusinessDate] = useState(businessDate);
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

  const mountedRef = useRef(true);
  const activeBusinessDateRef = useRef(businessDate);
  const readSeqRef = useRef(0);
  const mutationSeqRef = useRef(0);
  const mutationInFlightRef = useRef(false);
  const readAbortRef = useRef(null);
  const countedInputRef = useRef(countedInput);
  countedInputRef.current = countedInput;

  const applyClosingFormState = useCallback((next) => {
    setClosing(next.closing);
    setOpeningInput(next.openingInput);
    setEditingOpening(next.editingOpening);
    setCountedInput(next.countedInput);
    countedInputRef.current = next.countedInput;
    setOpeningError(next.openingError);
    setCountedError(next.countedError);
    setActionError(next.actionError);
  }, []);

  const applyOpeningSaveState = useCallback((next) => {
    setClosing(next.closing);
    setOpeningInput(next.openingInput);
    setEditingOpening(next.editingOpening);
    setCountedInput(next.countedInput);
    countedInputRef.current = next.countedInput;
    setOpeningError(next.openingError);
    setActionError(next.actionError);
  }, []);

  const applyDateResetState = useCallback((targetDate) => {
    const reset = buildDateResetState();
    setSettledBusinessDate(targetDate);
    setClosing(reset.closing);
    setOpeningInput(reset.openingInput);
    setEditingOpening(reset.editingOpening);
    setCountedInput(reset.countedInput);
    countedInputRef.current = reset.countedInput;
    setOpeningError(reset.openingError);
    setCountedError(reset.countedError);
    setActionError(reset.actionError);
    setReopenError(reset.reopenError);
    setSummaryModalOpen(reset.summaryModalOpen);
    setReopenConfirmOpen(reset.reopenConfirmOpen);
    setSavingOpening(reset.savingOpening);
    setSavingCount(reset.savingCount);
    setClosingDay(reset.closingDay);
    setReopening(reset.reopening);
  }, []);

  const loadClosing = useCallback(
    async (targetDate = activeBusinessDateRef.current) => {
      readAbortRef.current?.abort();
      const controller = new AbortController();
      readAbortRef.current = controller;
      const requestSeq = ++readSeqRef.current;

      setLoading(true);
      setError("");
      setClosing(null);

      try {
        const data = await closingsApi.getByDate(targetDate, { signal: controller.signal });
        if (
          !isCurrentReadResult({
            isMounted: mountedRef.current,
            requestSeq,
            activeSeq: readSeqRef.current,
            requestDate: targetDate,
            activeDate: activeBusinessDateRef.current,
          })
        ) {
          return;
        }
        if (!isMatchingBusinessDateResponse(data, targetDate)) {
          setClosing(null);
          setError("Received closing data for an unexpected business date.");
          return;
        }
        applyClosingFormState(buildClosingFormState(data));
      } catch (err) {
        if (err?.name === "AbortError") {
          return;
        }
        if (
          !isCurrentReadResult({
            isMounted: mountedRef.current,
            requestSeq,
            activeSeq: readSeqRef.current,
            requestDate: targetDate,
            activeDate: activeBusinessDateRef.current,
          })
        ) {
          return;
        }
        setClosing(null);
        setError(err.message || "Failed to load daily closing data.");
      } finally {
        if (
          isCurrentReadResult({
            isMounted: mountedRef.current,
            requestSeq,
            activeSeq: readSeqRef.current,
            requestDate: targetDate,
            activeDate: activeBusinessDateRef.current,
          })
        ) {
          setLoading(false);
        }
      }
    },
    [applyClosingFormState]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readAbortRef.current?.abort();
      mutationSeqRef.current += 1;
      mutationInFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeBusinessDateRef.current = businessDate;
    mutationSeqRef.current += 1;
    mutationInFlightRef.current = false;
    applyDateResetState(businessDate);
    loadClosing(businessDate);
    return () => {
      readAbortRef.current?.abort();
    };
  }, [businessDate, applyDateResetState, loadClosing]);

  const rawIsMutating = savingOpening || savingCount || closingDay || reopening;
  const renderState = resolveRenderClosingState({
    businessDate,
    settledBusinessDate,
    closing,
    loading,
    error,
    summaryModalOpen,
    reopenConfirmOpen,
    reopenError,
    isMutating: rawIsMutating,
  });
  const activeClosing = renderState.closing;
  const isClosed = activeClosing?.status === "closed";
  const isMutating = renderState.isMutating;

  async function handleSaveOpeningCash(event) {
    event.preventDefault();
    if (
      mutationInFlightRef.current ||
      !canSubmitClosingMutation({
        loading: renderState.loading,
        isMutating,
        closing: activeClosing,
        businessDate,
      }) ||
      isClosed
    ) {
      return;
    }
    setOpeningError("");
    setActionError("");
    const trimmed = openingInput.trim();
    if (!AMOUNT_REGEX.test(trimmed)) {
      setOpeningError("Enter a valid non-negative amount (up to 2 decimal places).");
      return;
    }

    const targetDate = businessDate;
    const requestMutationSeq = ++mutationSeqRef.current;
    mutationInFlightRef.current = true;
    setSavingOpening(true);
    try {
      const updated = await closingsApi.setOpeningCash(targetDate, trimmed);
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      if (!isMatchingBusinessDateResponse(updated, targetDate)) {
        setOpeningError("Received closing data for an unexpected business date.");
        return;
      }
      applyOpeningSaveState(buildOpeningSaveState(updated, countedInputRef.current));
    } catch (err) {
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      setOpeningError(err.message || "Unable to save opening cash.");
    } finally {
      if (
        isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        mutationInFlightRef.current = false;
        setSavingOpening(false);
      }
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
    if (activeClosing?.opening_cash === null || editingOpening) {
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
    if (
      mutationInFlightRef.current ||
      !canSubmitClosingMutation({
        loading: renderState.loading,
        isMutating,
        closing: activeClosing,
        businessDate,
      }) ||
      isClosed
    ) {
      return;
    }
    const { valid, counted, explicitOpening } = validateCountAndOpening();
    if (!valid) return;

    const targetDate = businessDate;
    const requestMutationSeq = ++mutationSeqRef.current;
    mutationInFlightRef.current = true;
    setSavingCount(true);
    try {
      const updated = await closingsApi.setCountedCash(targetDate, counted, explicitOpening);
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      if (!isMatchingBusinessDateResponse(updated, targetDate)) {
        setActionError("Received closing data for an unexpected business date.");
        return;
      }
      applyClosingFormState(buildClosingFormState(updated));
    } catch (err) {
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      setActionError(err.message || "Unable to save counted cash.");
    } finally {
      if (
        isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        mutationInFlightRef.current = false;
        setSavingCount(false);
      }
    }
  }

  async function handleConfirmClose(event) {
    event.preventDefault();
    if (
      mutationInFlightRef.current ||
      !canSubmitClosingMutation({
        loading: renderState.loading,
        isMutating,
        closing: activeClosing,
        businessDate,
      }) ||
      isClosed
    ) {
      return;
    }
    const { valid, counted, explicitOpening } = validateCountAndOpening();
    if (!valid) return;

    const targetDate = businessDate;
    const requestMutationSeq = ++mutationSeqRef.current;
    mutationInFlightRef.current = true;
    setClosingDay(true);
    try {
      const closed = await closingsApi.closeDay(targetDate, counted, explicitOpening);
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      if (!isMatchingBusinessDateResponse(closed, targetDate)) {
        setActionError("Received closing data for an unexpected business date.");
        return;
      }
      applyClosingFormState(buildClosingFormState(closed));
      setSummaryModalOpen(true);
    } catch (err) {
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      setActionError(err.message || "Unable to close business day.");
    } finally {
      if (
        isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        mutationInFlightRef.current = false;
        setClosingDay(false);
      }
    }
  }

  async function handleConfirmReopen() {
    if (
      mutationInFlightRef.current ||
      !canSubmitClosingMutation({
        loading: renderState.loading,
        isMutating,
        closing: activeClosing,
        businessDate,
      }) ||
      !isClosed
    ) {
      return;
    }
    const targetDate = businessDate;
    const requestMutationSeq = ++mutationSeqRef.current;
    mutationInFlightRef.current = true;
    setReopening(true);
    setReopenError("");
    try {
      const reopened = await closingsApi.reopenDay(targetDate);
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      if (!isMatchingBusinessDateResponse(reopened, targetDate)) {
        setReopenError("Received closing data for an unexpected business date.");
        return;
      }
      applyClosingFormState(buildClosingFormState(reopened));
      setReopenConfirmOpen(false);
      setSummaryModalOpen(false);
    } catch (err) {
      if (
        !isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        return;
      }
      setReopenError(err.message || "Unable to reopen business day.");
    } finally {
      if (
        isCurrentMutationResult({
          isMounted: mountedRef.current,
          requestMutationSeq,
          activeMutationSeq: mutationSeqRef.current,
          requestDate: targetDate,
          activeDate: activeBusinessDateRef.current,
        })
      ) {
        mutationInFlightRef.current = false;
        setReopening(false);
      }
    }
  }

  const {
    expectedCash: displayedExpectedCash,
    difference: displayedDifference,
    differenceStatus: displayedDifferenceStatus,
  } = computeClosingPreview({
    isClosed,
    closing: activeClosing,
    editingOpening,
    openingInput,
    countedInput,
  });

  const isShortfall = displayedDifferenceStatus === "shortfall";
  const isOverage = displayedDifferenceStatus === "overage";
  const provenanceLabel = getOpeningBalanceProvenanceLabel(activeClosing);
  const mismatchAdvisory = getOpeningCashMismatchAdvisory(activeClosing);

  return (
    <AppShell title="Daily closing" datePickerDisabled={isMutating}>
      {renderState.loading ? (
        <LoadingState message="Loading daily closing details..." />
      ) : renderState.error ? (
        <ErrorState
          title="Failed to load data"
          description={renderState.error}
          onRetry={() => loadClosing(businessDate)}
        />
      ) : (
        activeClosing && (
          <div className="max-w-xl mx-auto space-y-4">
            {/* Closed Day Banner matching Page 5 */}
            {isClosed && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-medium text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                  <span>
                    {formatBusinessDate(activeClosing.business_date)} is closed. Transactions are locked.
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
                    disabled={isMutating}
                    onClick={() => {
                      setReopenError("");
                      setReopenConfirmOpen(true);
                    }}
                    className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                  >
                    Reopen day
                  </button>
                </div>
              </div>
            )}

            {/* Opening Cash Rule Guidance Banners */}
            {!isClosed && activeClosing.opening_cash_status === "previous_day_open" && (
              <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-amber-900">
                  <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">
                      Previous recorded day ({formatBusinessDate(activeClosing.previous_open_date)}) is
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
                  disabled={isMutating}
                  onClick={() => {
                    if (!isMutating) setBusinessDate(activeClosing.previous_open_date);
                  }}
                  className="rounded-xl border border-amber-300 bg-white hover:bg-amber-100/50 disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                >
                  Open {formatBusinessDate(activeClosing.previous_open_date)}
                </button>
              </div>
            )}

            {!isClosed && activeClosing.opening_cash_status === "first_day" && (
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
                        {activeClosing.opening_cash !== null
                          ? formatCurrency(activeClosing.opening_cash)
                          : "Not set"}
                      </span>
                      {!isClosed && (
                        <button
                          type="button"
                          disabled={isMutating}
                          onClick={() => {
                            setOpeningInput(activeClosing.opening_cash ?? "");
                            setEditingOpening(true);
                          }}
                          aria-label="Edit opening cash"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-brand-blue hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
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
                          disabled={isMutating}
                          aria-label="Opening cash amount"
                          aria-invalid={Boolean(openingError)}
                          aria-describedby={openingError ? "opening-cash-error" : undefined}
                          value={openingInput}
                          onChange={(e) => {
                            setOpeningInput(e.target.value);
                            if (openingError) setOpeningError("");
                          }}
                          placeholder="0.00"
                          className={`w-full rounded-xl border pl-12 pr-3 py-2 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                            openingError
                              ? "border-red-500 focus:border-red-500"
                              : "border-slate-300 focus:border-brand-blue"
                          }`}
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={isMutating}
                        className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 inline-flex items-center gap-1.5"
                      >
                        {savingOpening && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>Save</span>
                      </button>
                      {activeClosing.opening_cash !== null && (
                        <button
                          type="button"
                          disabled={isMutating}
                          onClick={() => {
                            setOpeningInput(activeClosing.opening_cash ?? "");
                            setOpeningError("");
                            setEditingOpening(false);
                          }}
                          className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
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
                    + {formatCurrency(activeClosing.cash_income)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">Cash expenses</span>
                  <span className="font-semibold text-red-600">
                    − {formatCurrency(activeClosing.cash_expenses)}
                  </span>
                </div>
                {(() => {
                  const isNonZero = (val) =>
                    val !== undefined &&
                    val !== null &&
                    !/^0+(?:\.0+)?$/.test(String(val).trim());
                  const bw = activeClosing.bank_withdrawals ?? "0.00";
                  const oc = activeClosing.owner_contributions ?? "0.00";
                  const bd = activeClosing.bank_deposits ?? "0.00";
                  const ow = activeClosing.owner_withdrawals ?? "0.00";
                  if (![bw, oc, bd, ow].some(isNonZero)) return null;
                  return (
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      {isNonZero(bw) && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">Bank withdrawals</span>
                          <span className="font-semibold text-teal-700">+ {formatCurrency(bw)}</span>
                        </div>
                      )}
                      {isNonZero(oc) && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">Owner contributions</span>
                          <span className="font-semibold text-teal-700">+ {formatCurrency(oc)}</span>
                        </div>
                      )}
                      {isNonZero(bd) && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">Bank deposits</span>
                          <span className="font-semibold text-amber-800">− {formatCurrency(bd)}</span>
                        </div>
                      )}
                      {isNonZero(ow) && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">Personal withdrawals</span>
                          <span className="font-semibold text-amber-800">− {formatCurrency(ow)}</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Expected Cash (A) */}
              {(() => {
                const hasMovements = [
                  activeClosing.bank_withdrawals,
                  activeClosing.owner_contributions,
                  activeClosing.bank_deposits,
                  activeClosing.owner_withdrawals,
                ].some(
                  (val) =>
                    val !== undefined &&
                    val !== null &&
                    !/^0+(?:\.0+)?$/.test(String(val).trim())
                );
                const isNegativeExpected =
                  displayedExpectedCash !== null && String(displayedExpectedCash).startsWith("-");
                return (
                  <div className="pt-4 border-t border-slate-200 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-base font-bold text-slate-900">Expected cash (A)</span>
                      <span
                        className={`text-xl font-bold ${
                          isNegativeExpected ? "text-amber-700" : "text-brand-blue"
                        }`}
                      >
                        {displayedExpectedCash !== null
                          ? formatCurrency(displayedExpectedCash)
                          : "—"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {hasMovements
                        ? "A = Opening cash + Cash income − Cash expenses + Bank withdrawals + Owner contributions − Bank deposits − Personal withdrawals"
                        : "A = Opening cash + Cash income − Cash expenses"}
                    </p>
                    {isNegativeExpected && (
                      <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                        Expected drawer cash is negative based on your opening cash and recorded cash
                        movements. Review your opening cash and cash movement entries before closing.
                      </p>
                    )}
                  </div>
                );
              })()}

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
                        disabled={isClosed || isMutating}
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
                        disabled={isMutating}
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
                      Card ({formatCurrency(activeClosing.card_income)} in /{" "}
                      {formatCurrency(activeClosing.card_expenses)} out) and Mobile Money (
                      {formatCurrency(activeClosing.mobile_money_income)} in /{" "}
                      {formatCurrency(activeClosing.mobile_money_expenses)} out) do not impact cash in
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
                    disabled={isMutating}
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
        open={renderState.summaryModalOpen}
        closing={activeClosing}
        onClose={() => setSummaryModalOpen(false)}
        onRequestReopen={() => {
          setReopenError("");
          setReopenConfirmOpen(true);
        }}
      />

      <ConfirmDialog
        open={renderState.reopenConfirmOpen}
        title="Reopen business day?"
        description={`Reopening ${formatBusinessDate(businessDate)} will unlock transactions and clear the current closing snapshot. You will need to close the day again after making corrections.`}
        confirmLabel="Reopen day"
        loading={reopening}
        error={renderState.reopenError}
        onCancel={() => {
          setReopenConfirmOpen(false);
          setReopenError("");
        }}
        onConfirm={handleConfirmReopen}
      />
    </AppShell>
  );
}

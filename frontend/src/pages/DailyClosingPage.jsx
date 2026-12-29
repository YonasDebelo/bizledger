import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, Pencil, Printer } from "lucide-react";
import { closingsApi } from "../api/closingsApi";
import { dashboardApi } from "../api/dashboardApi";
import ClosingSummaryModal from "../components/closing/ClosingSummaryModal";
import PrintableClosingSummary from "../components/closing/PrintableClosingSummary";
import ConfirmDialog from "../components/common/ConfirmDialog";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import AppShell from "../components/layout/AppShell";
import { useBusinessDate } from "../context/DateContext";
import { useI18n } from "../context/I18nContext";
import { CURRENCY_CODE } from "../utils/formatters";
import { computeCreditPaymentBreakdown } from "../utils/creditMath";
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

function DifferenceBadge({ status, t }) {
  if (!status) return null;
  if (status === "shortfall") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-red-200/80 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700">
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{t("closing.shortfall")}</span>
      </span>
    );
  }
  if (status === "overage") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-200/80 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{t("closing.overage")}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
      <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{t("closing.balanced")}</span>
    </span>
  );
}

export default function DailyClosingPage() {
  const { businessDate, setBusinessDate } = useBusinessDate();
  const { t, tError, formatDate, formatMoney } = useI18n();
  const formatBusinessDate = formatDate;
  const formatCurrency = formatMoney;

  const [closing, setClosing] = useState(null);
  const [daySummary, setDaySummary] = useState(null);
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
        const [data, summaryResp] = await Promise.all([
          closingsApi.getByDate(targetDate, { signal: controller.signal }),
          dashboardApi.getSummary(targetDate, { signal: controller.signal }).catch(() => null),
        ]);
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
          setDaySummary(null);
          setError(t("closing.unexpectedDate"));
          return;
        }
        setDaySummary(summaryResp && summaryResp.business_date === targetDate ? summaryResp : null);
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
        setError(tError(err, "common.loadClosingFailed"));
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
      setOpeningError(t("validation.nonNegativeAmount"));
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
        setOpeningError(t("closing.unexpectedDate"));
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
      setOpeningError(tError(err, "common.saveOpeningFailed"));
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
      setCountedError(t("validation.countedCashRequired"));
      valid = false;
    }

    let explicitOpening = null;
    if (activeClosing?.opening_cash === null || editingOpening) {
      const trimmedOpen = openingInput.trim();
      if (!AMOUNT_REGEX.test(trimmedOpen)) {
        setOpeningError(t("validation.openingCashRequired"));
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
        setActionError(t("closing.unexpectedDate"));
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
      setActionError(tError(err, "common.saveCountFailed"));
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
        setActionError(t("closing.unexpectedDate"));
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
      setActionError(tError(err, "common.closeDayFailed"));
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
        setReopenError(t("closing.unexpectedDate"));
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
      setReopenError(tError(err, "common.reopenDayFailed"));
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
  const provenanceLabel = !activeClosing
    ? null
    : activeClosing.opening_cash_status === "carried_forward" && activeClosing.carried_from_date
      ? t("closing.carriedForwardFrom", { date: formatDate(activeClosing.carried_from_date) })
      : activeClosing.opening_cash_status === "set"
        ? t("closing.savedOpeningBalance")
        : null;
  const mismatchAdvisory =
    activeClosing &&
    activeClosing.opening_cash_mismatch &&
    activeClosing.prior_closed_date &&
    activeClosing.prior_closed_counted_cash !== null &&
    activeClosing.prior_closed_counted_cash !== undefined
      ? {
          title: t("closing.mismatchTitle"),
          message: t("closing.mismatchMessage", {
            saved:
              activeClosing.opening_cash !== null && activeClosing.opening_cash !== undefined
                ? formatMoney(activeClosing.opening_cash)
                : t("common.notSet"),
            date: formatDate(activeClosing.prior_closed_date),
            prior: formatMoney(activeClosing.prior_closed_counted_cash),
          }),
        }
      : null;

  return (
    <AppShell title={t("closing.title")} datePickerDisabled={isMutating}>
      {renderState.loading ? (
        <LoadingState message={t("closing.loading")} />
      ) : renderState.error ? (
        <ErrorState
          title={t("dashboard.loadFailedTitle")}
          description={renderState.error}
          onRetry={() => loadClosing(businessDate)}
        />
      ) : (
        activeClosing && (
          <>
          <PrintableClosingSummary closing={activeClosing} summary={daySummary} />
          <div className="no-print max-w-xl mx-auto space-y-4">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[38px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
              >
                <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isClosed ? t("closing.printSummary") : t("closing.printProvisional")}</span>
              </button>
            </div>
            {/* Closed Day Banner matching Page 5 */}
            {isClosed && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-medium text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                  <span>
                    {t("closing.closedBanner", { date: formatDate(activeClosing.business_date) })}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSummaryModalOpen(true)}
                    className="rounded-xl border border-emerald-300 bg-white hover:bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                  >
                    {t("closing.viewSummary")}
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
                    {t("closing.reopenDay")}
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
                      {t("closing.prevDayOpenTitle", { date: formatDate(activeClosing.previous_open_date) })}
                    </p>
                    <p className="mt-0.5">
                      {t("closing.prevDayOpenDesc")}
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
                  {t("closing.openPrevDay", { date: formatDate(activeClosing.previous_open_date) })}
                </button>
              </div>
            )}

            {!isClosed && activeClosing.opening_cash_status === "first_day" && (
              <div className="rounded-2xl bg-blue-50 border border-blue-100 px-4 py-3 flex items-start gap-2.5 text-xs text-brand-navy">
                <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                <span>{t("closing.firstDayHint")}</span>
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
                    <span className="text-sm text-slate-700">{t("closing.openingCash")}</span>
                    {provenanceLabel && (
                      <p className="text-xs text-slate-600">{provenanceLabel}</p>
                    )}
                  </div>

                  {!editingOpening ? (
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {activeClosing.opening_cash !== null
                          ? formatCurrency(activeClosing.opening_cash)
                          : t("common.notSet")}
                      </span>
                      {!isClosed && (
                        <button
                          type="button"
                          disabled={isMutating}
                          onClick={() => {
                            setOpeningInput(activeClosing.opening_cash ?? "");
                            setEditingOpening(true);
                          }}
                          aria-label={t("common.editOpeningCashAria")}
                          className="min-h-[38px] inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-brand-blue hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                          <span>{t("common.edit")}</span>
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
                          aria-label={t("closing.openingCashAmount")}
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
                        <span>{t("common.save")}</span>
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
                          {t("common.cancel")}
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
                  <span className="text-slate-600">{t("closing.cashIncome")}</span>
                  <span className="font-semibold text-emerald-700">
                    + {formatMoney(activeClosing.cash_income)}
                  </span>
                </div>
                {!/^0+(?:\.0+)?$/.test(String(activeClosing.credit_initial_cash ?? "0.00")) && (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-600">{t("closing.creditInitialCash")}</span>
                    <span className="font-semibold text-emerald-700">
                      + {formatMoney(activeClosing.credit_initial_cash)}
                    </span>
                  </div>
                )}
                {!/^0+(?:\.0+)?$/.test(String(activeClosing.credit_repayments_cash ?? "0.00")) && (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-600">{t("closing.creditRepaymentsCash")}</span>
                    <span className="font-semibold text-emerald-700">
                      + {formatMoney(activeClosing.credit_repayments_cash)}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">{t("closing.cashExpenses")}</span>
                  <span className="font-semibold text-red-600">
                    − {formatMoney(activeClosing.cash_expenses)}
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
                          <span className="text-slate-600">{t("closing.bankWithdrawals")}</span>
                          <span className="font-semibold text-teal-700">+ {formatCurrency(bw)}</span>
                        </div>
                      )}
                      {isNonZero(oc) && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">{t("closing.ownerContributions")}</span>
                          <span className="font-semibold text-teal-700">+ {formatCurrency(oc)}</span>
                        </div>
                      )}
                      {isNonZero(bd) && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">{t("closing.bankDeposits")}</span>
                          <span className="font-semibold text-amber-800">− {formatCurrency(bd)}</span>
                        </div>
                      )}
                      {isNonZero(ow) && (
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-600">{t("closing.ownerWithdrawals")}</span>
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
                const hasCreditCash = [
                  activeClosing.credit_initial_cash,
                  activeClosing.credit_repayments_cash,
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
                      <span className="text-base font-bold text-slate-900">{t("closing.expectedCashA")}</span>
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
                        ? t("closing.equationFull")
                        : hasCreditCash
                          ? t("closing.equationWithCredit")
                          : t("closing.equationSimple")}
                    </p>
                    {isNegativeExpected && (
                      <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                        {t("closing.negativeExpectedNote")}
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
                      {t("closing.countedCashB")}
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
                      {t("closing.countedHint")}
                    </p>
                    {!isClosed && (
                      <button
                        type="button"
                        disabled={isMutating}
                        onClick={handleSaveCountedDraft}
                        className="min-h-[38px] px-2.5 py-1 text-xs font-semibold text-slate-700 hover:text-brand-blue underline rounded-lg hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue disabled:opacity-50"
                      >
                        {savingCount ? t("closing.savingCount") : t("closing.saveCountDraft")}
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
                    <span className="text-sm font-bold text-slate-900">{t("closing.differenceBA")}</span>
                    <div className="text-right space-y-1">
                      <p
                        className={`text-lg font-bold tabular-nums ${
                          isShortfall
                            ? "text-red-600"
                            : isOverage
                              ? "text-amber-800"
                              : "text-slate-900"
                        }`}
                      >
                        {displayedDifference !== null
                          ? formatCurrency(displayedDifference, { signed: true })
                          : "—"}
                      </p>
                      <DifferenceBadge status={displayedDifferenceStatus} t={t} />
                    </div>
                  </div>
                  <p className="text-xs text-slate-600">{t("closing.differenceEquation")}</p>
                </div>

                <div className="rounded-xl bg-blue-50 border border-blue-100 px-4 py-3 flex items-start gap-2.5 text-xs text-brand-navy">
                  <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-semibold">{t("closing.digitalInfoTitle")}</p>
                    <p className="text-slate-600">
                      {t("closing.digitalInfoBody", {
                        cardIn: formatMoney(activeClosing.card_income),
                        cardOut: formatMoney(activeClosing.card_expenses),
                        momoIn: formatMoney(activeClosing.mobile_money_income),
                        momoOut: formatMoney(activeClosing.mobile_money_expenses),
                      })}
                    </p>
                    {activeClosing.credit_metrics_available === false ? (
                      <p className="text-slate-600 italic">{t("closing.legacySnapshotNote")}</p>
                    ) : (() => {
                      const cb = computeCreditPaymentBreakdown(activeClosing);
                      return (
                        <p className="text-slate-700">
                          {t("closing.creditInfoLine", {
                            issued: formatMoney(cb.issued),
                            paidAtSale: formatMoney(cb.paidAtSale),
                            unpaid: formatMoney(cb.unpaidAtSale),
                            repaid: formatMoney(cb.totalPayments),
                            laterRepaid: formatMoney(cb.laterRepayments),
                            cashRepaid: formatMoney(cb.cashRepaid),
                            digitalRepaid: formatMoney(cb.digitalRepaid),
                            date: formatDate(activeClosing.business_date),
                            outstanding: formatMoney(activeClosing.outstanding_credit_as_of_date ?? "0.00"),
                          })}
                        </p>
                      );
                    })()}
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
                    {t("closing.viewClosingSummary")}
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={isMutating}
                    className="w-full rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 text-white font-semibold text-sm py-3 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors inline-flex items-center justify-center gap-2"
                  >
                    {closingDay && <Loader2 className="h-4 w-4 animate-spin" />}
                    <span>{t("closing.confirmDailyClosing")}</span>
                  </button>
                )}
              </form>
            </div>
          </div>
          </>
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
        title={t("closing.reopenConfirmTitle")}
        description={t("closing.reopenConfirmDesc", { date: formatDate(businessDate) })}
        confirmLabel={t("closing.reopenDay")}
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

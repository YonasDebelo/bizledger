import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";
import { CURRENCY_CODE, getLocalIsoDate } from "../../utils/formatters";
import {
  classifyCreationError,
  createImmutableTransactionSnapshot,
  generateIdempotencyKey,
  isAttemptOwnedByCurrentUser,
} from "../../utils/transactionSubmission";

const CATEGORIES = ["Sales", "Supplies", "Expenses", "Utilities", "Transport", "Other"];
const AMOUNT_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;
const ZERO_AMOUNT_REGEX = /^0+(?:\.0{1,2})?$/;

function getCurrentLocalTimeHHMM() {
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export default function TransactionModal({
  open,
  initialTransaction = null,
  unresolvedAttempt = null,
  defaultBusinessDate,
  onClose,
  onSave,
  onPreserveUnresolvedAttempt,
  onClearUnresolvedAttempt,
  onReviewLedger,
}) {
  const { user, refreshUser } = useAuth();
  const isEditing = Boolean(initialTransaction);

  const [form, setForm] = useState({
    type: "income",
    amount: "",
    description: "",
    category: "Sales",
    payment_method: "cash",
    business_date: defaultBusinessDate || getLocalIsoDate(),
    transaction_time: getCurrentLocalTimeHHMM(),
  });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState(null);
  const [outcomeState, setOutcomeState] = useState(null);
  const containerRef = useRef(null);
  const amountInputRef = useRef(null);
  const mountedRef = useRef(true);
  const submitInFlightRef = useRef(false);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;

  const isUncertain = !isEditing && outcomeState === "uncertain" && Boolean(pendingAttempt);
  const fieldsDisabled = saving || isUncertain;

  useModalAccessibility({
    isOpen: Boolean(open),
    onClose,
    disabled: fieldsDisabled,
    containerRef,
    initialFocusRef: amountInputRef,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submitInFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    setPendingAttempt(null);
    setOutcomeState(null);
    setServerError("");
    submitInFlightRef.current = false;
    setSaving(false);
  }, [user?.id]);

  useEffect(() => {
    if (!isUncertain || !open) return undefined;
    function handleBeforeUnload(event) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isUncertain, open]);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    submitInFlightRef.current = false;
    setSaving(false);

    if (
      !initialTransaction &&
      unresolvedAttempt &&
      isAttemptOwnedByCurrentUser({
        attemptOwnerId: unresolvedAttempt.ownerUserId,
        currentOwnerId: activeUserIdRef.current,
      })
    ) {
      setForm({
        type: unresolvedAttempt.snapshot.type,
        amount: unresolvedAttempt.snapshot.amount,
        description: unresolvedAttempt.snapshot.description,
        category: unresolvedAttempt.snapshot.category || "Sales",
        payment_method: unresolvedAttempt.snapshot.payment_method,
        business_date: unresolvedAttempt.snapshot.business_date,
        transaction_time: (unresolvedAttempt.snapshot.transaction_time || "09:00").slice(0, 5),
      });
      setPendingAttempt(unresolvedAttempt);
      setOutcomeState("uncertain");
      setServerError(
        unresolvedAttempt.message ||
          "We couldn't confirm whether this transaction was saved. Retry safely or check your transactions."
      );
      return;
    }

    setServerError("");
    setPendingAttempt(null);
    setOutcomeState(null);

    if (initialTransaction) {
      setForm({
        type: initialTransaction.type,
        amount: initialTransaction.amount,
        description: initialTransaction.description,
        category: initialTransaction.category || "Sales",
        payment_method: initialTransaction.payment_method,
        business_date: initialTransaction.business_date,
        transaction_time: (initialTransaction.transaction_time || "09:00").slice(0, 5),
      });
    } else {
      setForm({
        type: "income",
        amount: "",
        description: "",
        category: "Sales",
        payment_method: "cash",
        business_date: defaultBusinessDate || getLocalIsoDate(),
        transaction_time: getCurrentLocalTimeHHMM(),
      });
    }
  }, [open, initialTransaction, unresolvedAttempt, defaultBusinessDate]);

  if (!open) return null;

  function handleTypeChange(nextType) {
    if (fieldsDisabled) return;
    setForm((prev) => {
      const autoCategory =
        !isEditing && prev.type !== nextType
          ? nextType === "income"
            ? "Sales"
            : "Supplies"
          : prev.category;
      return { ...prev, type: nextType, category: autoCategory };
    });
  }

  function validate() {
    const nextErrors = {};
    const trimmedAmount = form.amount.trim();
    if (!AMOUNT_REGEX.test(trimmedAmount) || ZERO_AMOUNT_REGEX.test(trimmedAmount)) {
      nextErrors.amount = "Enter a valid positive amount (up to 2 decimal places).";
    }
    if (!form.description.trim()) {
      nextErrors.description = "Please enter a description.";
    }
    if (!form.business_date) {
      nextErrors.business_date = "Please choose a business date.";
    }
    if (!form.transaction_time) {
      nextErrors.transaction_time = "Please enter a time.";
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitInFlightRef.current || saving) return;
    setServerError("");

    if (isEditing) {
      if (!validate()) return;
      const requestOwnerId = activeUserIdRef.current;
      submitInFlightRef.current = true;
      setSaving(true);
      try {
        await onSave({
          type: form.type,
          amount: form.amount.trim(),
          description: form.description.trim(),
          category: form.category,
          payment_method: form.payment_method,
          business_date: form.business_date,
          transaction_time: form.transaction_time,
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
        onClose();
      } catch (err) {
        if (
          !mountedRef.current ||
          !isAttemptOwnedByCurrentUser({
            attemptOwnerId: requestOwnerId,
            currentOwnerId: activeUserIdRef.current,
          })
        ) {
          return;
        }
        setServerError(err.message || "Unable to save transaction. Please try again.");
      } finally {
        submitInFlightRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
      return;
    }

    let attempt = pendingAttempt;
    if (!attempt || outcomeState !== "uncertain") {
      if (!validate()) return;
      let idempotencyKey;
      try {
        idempotencyKey = generateIdempotencyKey();
      } catch (err) {
        setServerError(
          err.message ||
            "Your browser cannot safely create this transaction right now. Please refresh or use a modern browser."
        );
        return;
      }
      attempt = {
        idempotencyKey,
        snapshot: createImmutableTransactionSnapshot({
          type: form.type,
          amount: form.amount.trim(),
          description: form.description.trim(),
          category: form.category,
          payment_method: form.payment_method,
          business_date: form.business_date,
          transaction_time: form.transaction_time,
        }),
        ownerUserId: activeUserIdRef.current,
      };
      setPendingAttempt(attempt);
    }

    if (
      !isAttemptOwnedByCurrentUser({
        attemptOwnerId: attempt.ownerUserId,
        currentOwnerId: activeUserIdRef.current,
      })
    ) {
      setPendingAttempt(null);
      setOutcomeState(null);
      return;
    }

    const priorUncertain = outcomeState === "uncertain";
    submitInFlightRef.current = true;
    setSaving(true);
    try {
      await onSave(attempt.snapshot, {
        idempotencyKey: attempt.idempotencyKey,
        ownerUserId: attempt.ownerUserId,
      });
      if (
        !mountedRef.current ||
        !isAttemptOwnedByCurrentUser({
          attemptOwnerId: attempt.ownerUserId,
          currentOwnerId: activeUserIdRef.current,
        })
      ) {
        return;
      }
      setPendingAttempt(null);
      setOutcomeState(null);
      onClose();
    } catch (err) {
      if (
        !mountedRef.current ||
        !isAttemptOwnedByCurrentUser({
          attemptOwnerId: attempt.ownerUserId,
          currentOwnerId: activeUserIdRef.current,
        })
      ) {
        return;
      }
      const classified = classifyCreationError(err, priorUncertain);
      setServerError(classified.message);
      if (classified.kind === "auth") {
        setPendingAttempt(null);
        setOutcomeState("auth");
        onClearUnresolvedAttempt?.();
        refreshUser?.();
      } else if (classified.preserveAttempt) {
        setOutcomeState("uncertain");
        onPreserveUnresolvedAttempt?.({
          ...attempt,
          message: classified.message,
        });
      } else {
        setPendingAttempt(null);
        setOutcomeState(classified.kind === "conflict" ? "conflict" : null);
        if (classified.kind === "conflict") {
          onClearUnresolvedAttempt?.(attempt.idempotencyKey);
        }
      }
    } finally {
      submitInFlightRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  function getDrawerHint() {
    if (form.payment_method !== "cash") {
      return "Digital payments are recorded in your ledger and do not impact physical cash in your drawer.";
    }
    return form.type === "income"
      ? "Cash in your drawer should go up by this amount."
      : "Cash in your drawer should go down by this amount.";
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !fieldsDisabled) onClose?.();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full max-w-[460px] rounded-2xl bg-white border border-slate-200 shadow-xl p-6 my-auto focus:outline-none"
      >
        <div className="flex items-center justify-between mb-5">
          <h2 id="tx-modal-title" className="text-lg font-bold text-slate-900">
            {isEditing ? "Edit transaction" : "Add transaction"}
          </h2>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            disabled={fieldsDisabled}
            className="text-slate-500 hover:text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed p-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {/* Segmented Income / Expense Toggle */}
          <div className="grid grid-cols-2 gap-2" role="group" aria-label="Transaction type">
            <button
              type="button"
              disabled={fieldsDisabled}
              aria-pressed={form.type === "income"}
              onClick={() => handleTypeChange("income")}
              className={`rounded-xl py-2.5 px-3 text-sm font-semibold border transition-colors disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                form.type === "income"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Money in (Income)
            </button>
            <button
              type="button"
              disabled={fieldsDisabled}
              aria-pressed={form.type === "expense"}
              onClick={() => handleTypeChange("expense")}
              className={`rounded-xl py-2.5 px-3 text-sm font-semibold border transition-colors disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                form.type === "expense"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Money out (Expense)
            </button>
          </div>

          <div>
            <label htmlFor="tx-amount" className="block text-sm font-medium text-slate-800 mb-1.5">
              Amount ({CURRENCY_CODE})
            </label>
            <input
              ref={amountInputRef}
              id="tx-amount"
              type="text"
              inputMode="decimal"
              disabled={fieldsDisabled}
              aria-invalid={Boolean(errors.amount)}
              aria-describedby={errors.amount ? "tx-amount-error" : undefined}
              value={form.amount}
              onChange={(e) => {
                setForm({ ...form, amount: e.target.value });
                if (errors.amount) setErrors({ ...errors, amount: "" });
              }}
              placeholder="0.00"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                errors.amount
                  ? "border-red-500 focus:border-red-500"
                  : "border-slate-300 focus:border-brand-blue"
              }`}
            />
            {errors.amount && (
              <p id="tx-amount-error" role="alert" className="mt-1 text-xs text-red-600">
                {errors.amount}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="tx-description" className="block text-sm font-medium text-slate-800 mb-1.5">
              Description
            </label>
            <input
              id="tx-description"
              type="text"
              maxLength={255}
              disabled={fieldsDisabled}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={errors.description ? "tx-description-error" : undefined}
              value={form.description}
              onChange={(e) => {
                setForm({ ...form, description: e.target.value });
                if (errors.description) setErrors({ ...errors, description: "" });
              }}
              placeholder="e.g. Cash sale - Invoice #1046"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                errors.description
                  ? "border-red-500 focus:border-red-500"
                  : "border-slate-300 focus:border-brand-blue"
              }`}
            />
            {errors.description && (
              <p id="tx-description-error" role="alert" className="mt-1 text-xs text-red-600">
                {errors.description}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tx-category" className="block text-sm font-medium text-slate-800 mb-1.5">
                Category
              </label>
              <select
                id="tx-category"
                disabled={fieldsDisabled}
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tx-method" className="block text-sm font-medium text-slate-800 mb-1.5">
                Payment method
              </label>
              <select
                id="tx-method"
                disabled={fieldsDisabled}
                value={form.payment_method}
                onChange={(e) => setForm({ ...form, payment_method: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
              >
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="mobile_money">Mobile Money</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tx-date" className="block text-sm font-medium text-slate-800 mb-1.5">
                Business date
              </label>
              <input
                id="tx-date"
                type="date"
                disabled={fieldsDisabled}
                aria-invalid={Boolean(errors.business_date)}
                aria-describedby={errors.business_date ? "tx-date-error" : undefined}
                value={form.business_date}
                onChange={(e) => {
                  setForm({ ...form, business_date: e.target.value });
                  if (errors.business_date) setErrors({ ...errors, business_date: "" });
                }}
                className={`w-full rounded-xl border px-3 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                  errors.business_date
                    ? "border-red-500 focus:border-red-500"
                    : "border-slate-300 focus:border-brand-blue"
                }`}
              />
              {errors.business_date && (
                <p id="tx-date-error" role="alert" className="mt-1 text-xs text-red-600">
                  {errors.business_date}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="tx-time" className="block text-sm font-medium text-slate-800 mb-1.5">
                Time
              </label>
              <input
                id="tx-time"
                type="time"
                disabled={fieldsDisabled}
                aria-invalid={Boolean(errors.transaction_time)}
                aria-describedby={errors.transaction_time ? "tx-time-error" : undefined}
                value={form.transaction_time}
                onChange={(e) => {
                  setForm({ ...form, transaction_time: e.target.value });
                  if (errors.transaction_time) setErrors({ ...errors, transaction_time: "" });
                }}
                className={`w-full rounded-xl border px-3 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                  errors.transaction_time
                    ? "border-red-500 focus:border-red-500"
                    : "border-slate-300 focus:border-brand-blue"
                }`}
              />
              {errors.transaction_time && (
                <p id="tx-time-error" role="alert" className="mt-1 text-xs text-red-600">
                  {errors.transaction_time}
                </p>
              )}
            </div>
          </div>

          <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy">
            {getDrawerHint()}
          </div>

          {serverError && (
            <div
              role="alert"
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                isUncertain
                  ? "bg-amber-50 border-amber-200 text-amber-900"
                  : "bg-red-50 border-red-200 text-red-700"
              }`}
            >
              {isUncertain && (
                <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span>{serverError}</span>
            </div>
          )}

          <div className="pt-2 flex flex-wrap items-center justify-end gap-2.5">
            {isUncertain ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (saving) return;
                    if (pendingAttempt) {
                      onPreserveUnresolvedAttempt?.({
                        ...pendingAttempt,
                        message:
                          serverError ||
                          "We couldn't confirm whether this transaction was saved. Retry safely or check your transactions.",
                      });
                    }
                    if (typeof onReviewLedger === "function") {
                      onReviewLedger();
                    } else {
                      onClose?.();
                    }
                  }}
                  disabled={saving}
                  className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                >
                  Check transactions
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors inline-flex items-center gap-2"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{saving ? "Retrying..." : "Retry saving"}</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={saving}
                  className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors inline-flex items-center gap-2"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>
                    {saving
                      ? isEditing
                        ? "Saving changes..."
                        : "Saving..."
                      : isEditing
                        ? "Save changes"
                        : "Save transaction"}
                  </span>
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

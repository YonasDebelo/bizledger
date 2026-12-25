import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Check,
  Info,
  Loader2,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";
import { CURRENCY_CODE, getLocalIsoDate } from "../../utils/formatters";
import {
  buildClassificationPayload,
  CASH_MOVEMENT_OPTIONS,
  detectScopeBoundaryChange,
  ENTRY_KINDS,
  resolveNextMovementDescription,
  resolveTransactionClassification,
} from "../../utils/transactionClassification";
import {
  classifyCreationError,
  createImmutableTransactionSnapshot,
  generateIdempotencyKey,
  isAttemptOwnedByCurrentUser,
} from "../../utils/transactionSubmission";

const CATEGORIES = ["Sales", "Supplies", "Expenses", "Utilities", "Transport", "Other"];
const AMOUNT_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;
const ZERO_AMOUNT_REGEX = /^0+(?:\.0{1,2})?$/;

const MOVEMENT_ICON_MAP = {
  [ENTRY_KINDS.BANK_WITHDRAWAL]: Building2,
  [ENTRY_KINDS.OWNER_CONTRIBUTION]: UserPlus,
  [ENTRY_KINDS.BANK_DEPOSIT]: Building2,
  [ENTRY_KINDS.OWNER_WITHDRAWAL]: UserMinus,
};

function getCurrentLocalTimeHHMM() {
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function buildInitialForm(initialTransaction, unresolvedAttempt, defaultBusinessDate) {
  if (!initialTransaction && unresolvedAttempt?.snapshot) {
    const snap = unresolvedAttempt.snapshot;
    const cls = resolveTransactionClassification(snap);
    return {
      entryMode: cls.isCashMovement ? "cash_movement" : snap.type === "expense" ? "expense" : "income",
      movementKind: cls.isCashMovement ? cls.entryKind : "",
      amount: snap.amount || "",
      description: snap.description || "",
      category: cls.isCashMovement ? "Sales" : snap.category || "Sales",
      payment_method: cls.isCashMovement ? "cash" : snap.payment_method || "cash",
      business_date: snap.business_date || defaultBusinessDate || getLocalIsoDate(),
      transaction_time: (snap.transaction_time || "09:00").slice(0, 5),
    };
  }

  if (initialTransaction) {
    const cls = resolveTransactionClassification(initialTransaction);
    if (cls.isCashMovement) {
      return {
        entryMode: "cash_movement",
        movementKind: cls.entryKind,
        amount: initialTransaction.amount,
        description: initialTransaction.description,
        category: "Sales",
        payment_method: "cash",
        business_date: initialTransaction.business_date,
        transaction_time: (initialTransaction.transaction_time || "09:00").slice(0, 5),
      };
    }
    return {
      entryMode: initialTransaction.type === "expense" ? "expense" : "income",
      movementKind: "",
      amount: initialTransaction.amount,
      description: initialTransaction.description,
      category: initialTransaction.category || "Sales",
      payment_method: initialTransaction.payment_method || "cash",
      business_date: initialTransaction.business_date,
      transaction_time: (initialTransaction.transaction_time || "09:00").slice(0, 5),
    };
  }

  return {
    entryMode: "income",
    movementKind: "",
    amount: "",
    description: "",
    category: "Sales",
    payment_method: "cash",
    business_date: defaultBusinessDate || getLocalIsoDate(),
    transaction_time: getCurrentLocalTimeHHMM(),
  };
}

export default function TransactionModal(props) {
  if (!props.open) return null;
  return <TransactionModalBody {...props} />;
}

function TransactionModalBody({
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
  const initialOwnedAttempt =
    !initialTransaction &&
    unresolvedAttempt &&
    isAttemptOwnedByCurrentUser({
      attemptOwnerId: unresolvedAttempt.ownerUserId,
      currentOwnerId: user?.id ?? null,
    })
      ? unresolvedAttempt
      : null;

  const [form, setForm] = useState(() =>
    buildInitialForm(initialTransaction, initialOwnedAttempt, defaultBusinessDate)
  );
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(() =>
    initialOwnedAttempt
      ? initialOwnedAttempt.message ||
        "We couldn't confirm whether this transaction was saved. Retry safely or check your transactions."
      : ""
  );
  const [saving, setSaving] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState(() => initialOwnedAttempt);
  const [outcomeState, setOutcomeState] = useState(() =>
    initialOwnedAttempt ? "uncertain" : null
  );
  const [reclassifyConfirmPending, setReclassifyConfirmPending] = useState(false);
  const containerRef = useRef(null);
  const amountInputRef = useRef(null);
  const mountedRef = useRef(true);
  const submitInFlightRef = useRef(false);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;

  const isUncertain = !isEditing && outcomeState === "uncertain" && Boolean(pendingAttempt);
  const fieldsDisabled = saving || isUncertain;
  const isMovementMode = form.entryMode === "cash_movement";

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
    setReclassifyConfirmPending(false);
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
    setReclassifyConfirmPending(false);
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
      setForm(buildInitialForm(null, unresolvedAttempt, defaultBusinessDate));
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
    setForm(buildInitialForm(initialTransaction, null, defaultBusinessDate));
  }, [open, initialTransaction, unresolvedAttempt, defaultBusinessDate]);

  if (!open) return null;

  function handlePrimaryModeChange(nextMode) {
    if (fieldsDisabled) return;
    setReclassifyConfirmPending(false);
    setErrors((prev) => ({ ...prev, movementKind: "" }));
    setForm((prev) => {
      if (nextMode === "cash_movement") {
        return {
          ...prev,
          entryMode: "cash_movement",
          movementKind: prev.entryMode === "cash_movement" ? prev.movementKind : "",
        };
      }
      const autoCategory =
        !isEditing && prev.entryMode !== nextMode
          ? nextMode === "income"
            ? "Sales"
            : "Supplies"
          : prev.category;
      const cleanedDesc =
        !isEditing && prev.entryMode === "cash_movement" && prev.movementKind
          ? resolveNextMovementDescription(prev.description, prev.movementKind) === prev.description &&
            ["Bank deposit", "Bank withdrawal", "Personal withdrawal", "Owner contribution"].includes(
              prev.description.trim()
            )
            ? ""
            : prev.description
          : prev.description;
      return {
        ...prev,
        entryMode: nextMode,
        category: autoCategory,
        description: cleanedDesc,
      };
    });
  }

  function handleSelectMovementKind(nextKind) {
    if (fieldsDisabled) return;
    setReclassifyConfirmPending(false);
    setErrors((prev) => ({ ...prev, movementKind: "", description: "" }));
    setForm((prev) => ({
      ...prev,
      entryMode: "cash_movement",
      movementKind: nextKind,
      description: resolveNextMovementDescription(prev.description, nextKind),
    }));
  }

  function validate() {
    const nextErrors = {};
    if (form.entryMode === "cash_movement" && !form.movementKind) {
      nextErrors.movementKind = "Please choose a cash movement action.";
    }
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
      const boundary = detectScopeBoundaryChange(initialTransaction, form.entryMode);
      if (boundary.changed && !reclassifyConfirmPending) {
        setReclassifyConfirmPending(true);
        return;
      }

      const requestOwnerId = activeUserIdRef.current;
      const payload = buildClassificationPayload(form);
      submitInFlightRef.current = true;
      setSaving(true);
      try {
        await onSave(payload);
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
      const builtPayload = buildClassificationPayload(form);
      attempt = {
        idempotencyKey,
        snapshot: createImmutableTransactionSnapshot(builtPayload),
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
    if (isMovementMode) {
      const selected = CASH_MOVEMENT_OPTIONS.find((item) => item.entryKind === form.movementKind);
      if (!selected) {
        return "Cash movements affect physical drawer cash only (bookkeeping record; does not initiate an online bank transfer).";
      }
      return selected.drawerImpact === "in"
        ? "Cash only — increases physical cash in your drawer. Excluded from earned income (bookkeeping record only)."
        : "Cash only — reduces physical cash in your drawer. Excluded from operating expenses (bookkeeping record only).";
    }
    if (form.payment_method !== "cash") {
      return "Digital payments are recorded in your ledger and do not impact physical cash in your drawer.";
    }
    return form.entryMode === "income"
      ? "Cash in your drawer should go up by this amount."
      : "Cash in your drawer should go down by this amount.";
  }

  const boundaryInfo = isEditing ? detectScopeBoundaryChange(initialTransaction, form.entryMode) : null;
  const intoDrawerOptions = CASH_MOVEMENT_OPTIONS.filter((opt) => opt.group === "in");
  const outOfDrawerOptions = CASH_MOVEMENT_OPTIONS.filter((opt) => opt.group === "out");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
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
        className="w-full max-w-[500px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-xl p-5 sm:p-6 focus:outline-none"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="tx-modal-title" className="text-lg font-bold text-slate-900">
            {isEditing ? "Edit entry" : "Add entry"}
          </h2>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            disabled={fieldsDisabled}
            className="text-slate-500 hover:text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed p-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {/* Primary 3-tab entry selector: Income | Expense | Cash movement */}
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Entry classification">
            <button
              type="button"
              disabled={fieldsDisabled}
              aria-pressed={form.entryMode === "income"}
              onClick={() => handlePrimaryModeChange("income")}
              className={`rounded-xl py-2.5 px-2.5 text-xs sm:text-sm font-semibold border transition-all duration-150 active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                form.entryMode === "income"
                  ? "bg-brand-blue border-brand-blue text-white shadow-xs"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Income
            </button>
            <button
              type="button"
              disabled={fieldsDisabled}
              aria-pressed={form.entryMode === "expense"}
              onClick={() => handlePrimaryModeChange("expense")}
              className={`rounded-xl py-2.5 px-2.5 text-xs sm:text-sm font-semibold border transition-all duration-150 active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                form.entryMode === "expense"
                  ? "bg-brand-blue border-brand-blue text-white shadow-xs"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Expense
            </button>
            <button
              type="button"
              disabled={fieldsDisabled}
              aria-pressed={isMovementMode}
              onClick={() => handlePrimaryModeChange("cash_movement")}
              className={`rounded-xl py-2.5 px-2.5 text-xs sm:text-sm font-semibold border transition-all duration-150 active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                isMovementMode
                  ? "bg-brand-navy border-brand-navy text-white shadow-xs"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Cash movement
            </button>
          </div>

          {/* Secondary Cash Movement Selector */}
          {isMovementMode && (
            <div className="biz-panel-reveal rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
              {[
                { title: "Money into drawer", items: intoDrawerOptions, badgeArrow: ArrowDownLeft },
                { title: "Money out of drawer", items: outOfDrawerOptions, badgeArrow: ArrowUpRight },
              ].map((group) => {
                const DirIcon = group.badgeArrow;
                return (
                  <div key={group.title} className="space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                      <DirIcon className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      <span>{group.title}</span>
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {group.items.map((opt) => {
                        const SelectedIcon = MOVEMENT_ICON_MAP[opt.entryKind];
                        const isSelected = form.movementKind === opt.entryKind;
                        return (
                          <button
                            key={opt.entryKind}
                            type="button"
                            disabled={fieldsDisabled}
                            aria-pressed={isSelected}
                            onClick={() => handleSelectMovementKind(opt.entryKind)}
                            className={`text-left rounded-xl border p-2.5 transition-all duration-150 active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-start gap-2.5 ${
                              isSelected
                                ? "bg-white border-brand-blue ring-1 ring-brand-blue shadow-xs"
                                : "bg-white border-slate-200 hover:border-slate-300"
                            }`}
                          >
                            <div
                              className={`h-7 w-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                                isSelected
                                  ? "bg-brand-blue text-white"
                                  : "bg-slate-100 text-slate-600"
                              }`}
                            >
                              <SelectedIcon className="h-4 w-4" aria-hidden="true" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-xs font-semibold text-slate-900">
                                  {opt.label}
                                </span>
                                {isSelected && (
                                  <Check className="h-3.5 w-3.5 text-brand-blue shrink-0" aria-hidden="true" />
                                )}
                              </div>
                              <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                                {opt.helper}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {errors.movementKind && (
                <p role="alert" className="text-xs text-red-600 font-medium">
                  {errors.movementKind}
                </p>
              )}
            </div>
          )}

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
              placeholder={
                isMovementMode ? "e.g. CBE branch cash drop" : "e.g. Cash sale - Invoice #1046"
              }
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

          {!isMovementMode && (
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
          )}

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

          <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy flex items-start gap-2">
            <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
            <span>{getDrawerHint()}</span>
          </div>

          {isEditing && reclassifyConfirmPending && boundaryInfo?.changed && (
            <div
              role="alert"
              className="biz-panel-reveal rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-3 text-xs text-amber-950 space-y-1.5"
            >
              <p className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" aria-hidden="true" />
                <span>Confirm classification change</span>
              </p>
              <p>
                {boundaryInfo.toOperating
                  ? "Changing this cash movement to an operating transaction will include it in Total income / Total expenses on your Dashboard and Daily closing."
                  : "Changing this operating transaction to a cash movement will remove it from Total income / Total expenses while continuing to adjust physical cash in your drawer."}
              </p>
            </div>
          )}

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
                  onClick={() => {
                    if (reclassifyConfirmPending) {
                      setReclassifyConfirmPending(false);
                      return;
                    }
                    onClose?.();
                  }}
                  disabled={saving}
                  className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                >
                  {reclassifyConfirmPending ? "Back" : "Cancel"}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-all active:scale-[0.99] inline-flex items-center gap-2"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>
                    {saving
                      ? isEditing
                        ? "Saving changes..."
                        : "Saving..."
                      : isEditing
                        ? reclassifyConfirmPending
                          ? "Confirm change"
                          : "Save changes"
                        : isMovementMode
                          ? "Save movement"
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

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Banknote,
  Building2,
  Check,
  CheckCircle2,
  CreditCard,
  HandCoins,
  Info,
  Loader2,
  Smartphone,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { authApi } from "../../api/authApi";
import { getCookie } from "../../api/client";
import { creditApi } from "../../api/creditApi";
import { useAuth } from "../../context/AuthContext";
import { useI18n } from "../../context/I18nContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";
import { computeCreditSalePreview } from "../../utils/creditMath";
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
  buildAddAnotherFormState,
  buildConfirmedCreationNotice,
  getCurrentLocalTimeHHMM,
  getDefaultCategoryForMode,
  hasUnsavedEntryDraft,
  shouldPreventEnterSubmit,
} from "../../utils/transactionEntry";
import {
  classifyCreationError,
  createImmutableTransactionSnapshot,
  executeSessionPinnedCreation,
  generateIdempotencyKey,
  isAttemptOwnedByCurrentUser,
} from "../../utils/transactionSubmission";

const CATEGORIES = ["Sales", "Supplies", "Expenses", "Utilities", "Transport", "Other"];
const CATEGORY_KEY_MAP = {
  Sales: "transactions.catSales",
  Supplies: "transactions.catSupplies",
  Expenses: "transactions.catExpenses",
  Utilities: "transactions.catUtilities",
  Transport: "transactions.catTransport",
  Other: "transactions.catOther",
};
const MOVEMENT_TEXT_KEYS = {
  [ENTRY_KINDS.BANK_WITHDRAWAL]: {
    label: "entry.bankWithdrawalLabel",
    helper: "entry.bankWithdrawalHelper",
  },
  [ENTRY_KINDS.OWNER_CONTRIBUTION]: {
    label: "entry.ownerContributionLabel",
    helper: "entry.ownerContributionHelper",
  },
  [ENTRY_KINDS.BANK_DEPOSIT]: {
    label: "entry.bankDepositLabel",
    helper: "entry.bankDepositHelper",
  },
  [ENTRY_KINDS.OWNER_WITHDRAWAL]: {
    label: "entry.ownerWithdrawalLabel",
    helper: "entry.ownerWithdrawalHelper",
  },
};
const AMOUNT_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;
const ZERO_AMOUNT_REGEX = /^0+(?:\.0{1,2})?$/;

const PAYMENT_OPTIONS = [
  { value: "cash", labelKey: "dashboard.cashChannel", Icon: Banknote },
  { value: "card", labelKey: "dashboard.cardChannel", Icon: CreditCard },
  { value: "mobile_money", labelKey: "dashboard.mobileMoneyChannel", Icon: Smartphone },
];

const MOVEMENT_ICON_MAP = {
  [ENTRY_KINDS.BANK_WITHDRAWAL]: Building2,
  [ENTRY_KINDS.OWNER_CONTRIBUTION]: UserPlus,
  [ENTRY_KINDS.BANK_DEPOSIT]: Building2,
  [ENTRY_KINDS.OWNER_WITHDRAWAL]: UserMinus,
};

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
  defaultCreditMode = false,
  defaultCustomerId = "",
  onClose,
  onSave,
  onCreditSaved,
  onPreserveUnresolvedAttempt,
  onClearUnresolvedAttempt,
  onReviewLedger,
}) {
  const { user, refreshUser } = useAuth();
  const { t, tError, formatMoney } = useI18n();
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
  const [isCreditMode, setIsCreditMode] = useState(() => Boolean(!isEditing && defaultCreditMode));
  const [customers, setCustomers] = useState([]);
  const [customersLoading, setCustomersLoading] = useState(false);
  const [customerId, setCustomerId] = useState(() => defaultCustomerId || "");
  const [initialPaidAmount, setInitialPaidAmount] = useState("");
  const [initialPaidMethod, setInitialPaidMethod] = useState("cash");
  const [dueDate, setDueDate] = useState("");
  const [showQuickCustomer, setShowQuickCustomer] = useState(false);
  const [quickCustName, setQuickCustName] = useState("");
  const [quickCustPhone, setQuickCustPhone] = useState("");
  const [quickCustBusy, setQuickCustBusy] = useState(false);
  const [quickCustError, setQuickCustError] = useState("");
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(() =>
    initialOwnedAttempt
      ? initialOwnedAttempt.message ||
        "We couldn't confirm whether this transaction was saved. Retry safely or check your transactions."
      : ""
  );
  const [inlineNotice, setInlineNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState(() => initialOwnedAttempt);
  const [outcomeState, setOutcomeState] = useState(() =>
    initialOwnedAttempt ? "uncertain" : null
  );
  const [reclassifyConfirmPending, setReclassifyConfirmPending] = useState(false);
  const [discardConfirmPending, setDiscardConfirmPending] = useState(false);

  const containerRef = useRef(null);
  const amountInputRef = useRef(null);
  const descriptionInputRef = useRef(null);
  const dateInputRef = useRef(null);
  const timeInputRef = useRef(null);
  const firstMovementBtnRef = useRef(null);
  const keepEditingBtnRef = useRef(null);
  const mountedRef = useRef(true);
  const submitInFlightRef = useRef(false);
  const pendingFocusAmountRef = useRef(false);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;

  const isUncertain = !isEditing && outcomeState === "uncertain" && Boolean(pendingAttempt);
  const fieldsDisabled = saving || isUncertain;
  const isMovementMode = form.entryMode === "cash_movement";
  const isCreditSaleActive = !isEditing && form.entryMode === "income" && isCreditMode;
  const isDirtyDraft = hasUnsavedEntryDraft(form, isEditing);

  useEffect(() => {
    if (!open || !isCreditSaleActive) return undefined;
    let active = true;
    setCustomersLoading(true);
    creditApi
      .listCustomers({ page: 1, page_size: 100 })
      .then((resp) => {
        if (!active) return;
        const list = Array.isArray(resp?.items) ? resp.items : [];
        setCustomers(list);
      })
      .catch(() => {
        if (!active) return;
        setCustomers([]);
      })
      .finally(() => {
        if (active) setCustomersLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, isCreditSaleActive]);

  const handleProtectedClose = useCallback(() => {
    if (fieldsDisabled) return;
    if (isDirtyDraft && !discardConfirmPending) {
      setDiscardConfirmPending(true);
      return;
    }
    onClose?.();
  }, [fieldsDisabled, isDirtyDraft, discardConfirmPending, onClose]);

  useModalAccessibility({
    isOpen: Boolean(open),
    onClose: handleProtectedClose,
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
    setInlineNotice("");
    setReclassifyConfirmPending(false);
    setDiscardConfirmPending(false);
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
    if (!open || saving || isUncertain || !pendingFocusAmountRef.current) return;
    pendingFocusAmountRef.current = false;
    amountInputRef.current?.focus();
  }, [open, saving, isUncertain]);

  useEffect(() => {
    if (!open || !discardConfirmPending) return;
    const timer = window.requestAnimationFrame(() => {
      keepEditingBtnRef.current?.scrollIntoView({ block: "nearest" });
      keepEditingBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(timer);
  }, [open, discardConfirmPending]);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setInlineNotice("");
    setReclassifyConfirmPending(false);
    setDiscardConfirmPending(false);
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
      if (unresolvedAttempt.isCredit && unresolvedAttempt.snapshot) {
        const snap = unresolvedAttempt.snapshot;
        setIsCreditMode(true);
        setCustomerId(snap.customer_id ? String(snap.customer_id) : "");
        setInitialPaidAmount(
          snap.initial_payment_amount && !ZERO_AMOUNT_REGEX.test(String(snap.initial_payment_amount))
            ? String(snap.initial_payment_amount)
            : ""
        );
        setInitialPaidMethod(snap.initial_payment_method || "cash");
        setDueDate(snap.due_date || "");
      }
      setOutcomeState("uncertain");
      setServerError(unresolvedAttempt.message || t("recovery.uncertainSave"));
      return;
    }

    setServerError("");
    setPendingAttempt(null);
    setOutcomeState(null);
    setIsCreditMode(Boolean(!initialTransaction && defaultCreditMode));
    setCustomerId(defaultCustomerId || "");
    setInitialPaidAmount("");
    setInitialPaidMethod("cash");
    setDueDate("");
    setShowQuickCustomer(false);
    setQuickCustName("");
    setQuickCustPhone("");
    setQuickCustError("");
    setForm(buildInitialForm(initialTransaction, null, defaultBusinessDate));
  }, [open, initialTransaction, unresolvedAttempt, defaultBusinessDate, defaultCreditMode, defaultCustomerId]);

  if (!open) return null;

  function handlePrimaryModeChange(nextMode) {
    if (fieldsDisabled) return;
    setReclassifyConfirmPending(false);
    setDiscardConfirmPending(false);
    setInlineNotice("");
    setErrors((prev) => ({ ...prev, movementKind: "" }));
    setForm((prev) => {
      if (nextMode === "cash_movement") {
        setIsCreditMode(false);
        return {
          ...prev,
          entryMode: "cash_movement",
          movementKind: prev.entryMode === "cash_movement" ? prev.movementKind : "",
        };
      }
      if (nextMode === "expense") {
        setIsCreditMode(false);
      }
      const autoCategory =
        !isEditing && prev.entryMode !== nextMode
          ? getDefaultCategoryForMode(nextMode)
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
    setDiscardConfirmPending(false);
    setInlineNotice("");
    setErrors((prev) => ({ ...prev, movementKind: "", description: "" }));
    setForm((prev) => ({
      ...prev,
      entryMode: "cash_movement",
      movementKind: nextKind,
      description: resolveNextMovementDescription(prev.description, nextKind),
    }));
  }

  async function handleQuickCreateCustomer() {
    setQuickCustError("");
    if (!quickCustName.trim()) {
      setQuickCustError(t("validation.customerNameRequired"));
      return;
    }
    setQuickCustBusy(true);
    try {
      const created = await creditApi.createCustomer({
        name: quickCustName.trim(),
        phone: quickCustPhone.trim() || null,
      });
      setCustomers((prev) => [created, ...prev]);
      setCustomerId(String(created.id));
      setQuickCustName("");
      setQuickCustPhone("");
      setShowQuickCustomer(false);
      setErrors((prev) => ({ ...prev, customerId: "" }));
    } catch (err) {
      setQuickCustError(tError(err));
    } finally {
      setQuickCustBusy(false);
    }
  }

  function validate() {
    const nextErrors = {};
    if (form.entryMode === "cash_movement" && !form.movementKind) {
      nextErrors.movementKind = t("validation.selectMovementAction");
    }
    const trimmedAmount = form.amount.trim();
    if (!AMOUNT_REGEX.test(trimmedAmount) || ZERO_AMOUNT_REGEX.test(trimmedAmount)) {
      nextErrors.amount = t("validation.positiveAmount");
    }
    if (!form.description.trim()) {
      nextErrors.description = t("validation.descriptionRequired");
    }
    if (!form.business_date) {
      nextErrors.business_date = t("validation.dateRequired");
    }
    if (!form.transaction_time) {
      nextErrors.transaction_time = t("validation.timeRequired");
    }
    if (isCreditSaleActive) {
      if (!customerId) {
        nextErrors.customerId = t("validation.customerRequired");
      }
      const trimmedInit = initialPaidAmount.trim();
      if (trimmedInit !== "") {
        const creditPreview = computeCreditSalePreview(trimmedAmount, trimmedInit, initialPaidMethod);
        if (!creditPreview || creditPreview.invalidInitial) {
          nextErrors.initialPaidAmount = creditPreview?.initialExceedsSale
            ? t("validation.initialPaymentTooHigh")
            : t("validation.nonNegativeAmount");
        }
      }
      if (dueDate && form.business_date && dueDate < form.business_date) {
        nextErrors.dueDate = t("validation.dueDateBeforeSale");
      }
    }
    setErrors(nextErrors);
    const valid = Object.keys(nextErrors).length === 0;
    if (!valid) {
      if (nextErrors.movementKind) {
        firstMovementBtnRef.current?.focus();
      } else if (nextErrors.amount) {
        amountInputRef.current?.focus();
      } else if (nextErrors.description) {
        descriptionInputRef.current?.focus();
      } else if (nextErrors.business_date) {
        dateInputRef.current?.focus();
      } else if (nextErrors.transaction_time) {
        timeInputRef.current?.focus();
      }
    }
    return valid;
  }

  async function submitEntry({ addAnother = false } = {}) {
    if (submitInFlightRef.current || saving) return;
    setServerError("");
    setInlineNotice("");
    setDiscardConfirmPending(false);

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
        setServerError(tError(err, "entry.saveFailed"));
      } finally {
        submitInFlightRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
      return;
    }

    if (isCreditSaleActive) {
      let attempt = pendingAttempt;
      if (!attempt || outcomeState !== "uncertain") {
        if (!validate()) return;
        let idempotencyKey;
        try {
          idempotencyKey = generateIdempotencyKey();
        } catch {
          setServerError(t("recovery.cryptoUnavailable"));
          return;
        }
        const trimmedInit = initialPaidAmount.trim() || "0.00";
        const hasInit = !ZERO_AMOUNT_REGEX.test(trimmedInit);
        const creditPayload = Object.freeze({
          customer_id: Number(customerId),
          description: form.description.trim(),
          category: form.category || "Sales",
          amount: form.amount.trim(),
          initial_payment_amount: hasInit ? trimmedInit : "0.00",
          initial_payment_method: hasInit ? initialPaidMethod : null,
          business_date: form.business_date,
          transaction_time: form.transaction_time,
          due_date: dueDate || null,
        });
        attempt = {
          idempotencyKey,
          isCredit: true,
          snapshot: creditPayload,
          ownerUserId: activeUserIdRef.current,
        };
        setPendingAttempt(attempt);
      }

      const priorUncertain = outcomeState === "uncertain";
      submitInFlightRef.current = true;
      setSaving(true);
      try {
        const createdSale = await executeSessionPinnedCreation({
          requestOwnerId: attempt.ownerUserId,
          readCsrfToken: () => getCookie("csrf_token"),
          getMe: () => authApi.getMe(),
          createTransaction: ({ csrfToken }) =>
            creditApi.createSale(attempt.snapshot, {
              idempotencyKey: attempt.idempotencyKey,
              csrfToken,
              as_of: attempt.snapshot.business_date,
            }),
          onSessionChanged: async () => {
            onClearUnresolvedAttempt?.();
            await refreshUser?.();
          },
        });
        if (!mountedRef.current) return;
        setPendingAttempt(null);
        setOutcomeState(null);
        onClearUnresolvedAttempt?.(attempt.idempotencyKey);
        await onCreditSaved?.(createdSale);
        if (addAnother && !priorUncertain) {
          setErrors({});
          setServerError("");
          setInitialPaidAmount("");
          setDueDate("");
          setForm((prev) => buildAddAnotherFormState(prev, defaultBusinessDate));
          setInlineNotice(
            t("entry.recordedCreditNotice", {
              customer: createdSale.customer_name,
              amount: formatMoney(createdSale.original_amount),
              outstanding: formatMoney(createdSale.outstanding_amount),
            })
          );
          pendingFocusAmountRef.current = true;
        } else {
          onClose();
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const classified = classifyCreationError(err, priorUncertain);
        if (classified.kind === "auth") {
          setPendingAttempt(null);
          setOutcomeState("auth");
          setServerError(t("recovery.sessionExpired"));
          onClearUnresolvedAttempt?.();
          refreshUser?.();
        } else if (classified.preserveAttempt) {
          const msg = priorUncertain ? t("recovery.uncertainRetryStill") : t("recovery.uncertainSave");
          setOutcomeState("uncertain");
          setServerError(msg);
          onPreserveUnresolvedAttempt?.({ ...attempt, message: msg });
        } else {
          setPendingAttempt(null);
          setOutcomeState(classified.kind === "conflict" ? "conflict" : null);
          if (classified.kind === "conflict") {
            onClearUnresolvedAttempt?.(attempt.idempotencyKey);
          }
          setServerError(tError(err));
        }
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
      } catch {
        setServerError(t("recovery.cryptoUnavailable"));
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
      const created = await onSave(attempt.snapshot, {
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
      if (addAnother && !priorUncertain) {
        setErrors({});
        setServerError("");
        setForm((prev) => buildAddAnotherFormState(prev, defaultBusinessDate));
        setInlineNotice(`${buildConfirmedCreationNotice(created || attempt.snapshot)} ${t("entry.readyForNext")}`);
        pendingFocusAmountRef.current = true;
      } else {
        onClose();
      }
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

  function handleSubmit(event) {
    event.preventDefault();
    submitEntry({ addAnother: false });
  }

  function handleFormKeyDown(event) {
    if (
      shouldPreventEnterSubmit({
        key: event.key,
        isComposing: event.nativeEvent?.isComposing,
        targetTagName: event.target?.tagName,
        targetType: event.target?.type,
      })
    ) {
      event.preventDefault();
    }
  }

  function getDrawerHint() {
    if (isMovementMode) {
      const selected = CASH_MOVEMENT_OPTIONS.find((item) => item.entryKind === form.movementKind);
      if (!selected) {
        return t("entry.drawerHintMovementNone");
      }
      return selected.drawerImpact === "in"
        ? t("entry.drawerHintMovementIn")
        : t("entry.drawerHintMovementOut");
    }
    if (form.payment_method !== "cash") {
      return t("entry.drawerHintDigital");
    }
    return form.entryMode === "income"
      ? t("entry.drawerHintCashIncome")
      : t("entry.drawerHintCashExpense");
  }

  const boundaryInfo = isEditing ? detectScopeBoundaryChange(initialTransaction, form.entryMode) : null;
  const intoDrawerOptions = CASH_MOVEMENT_OPTIONS.filter((opt) => opt.group === "in");
  const outOfDrawerOptions = CASH_MOVEMENT_OPTIONS.filter((opt) => opt.group === "out");
  const isHistoricalDate = Boolean(form.business_date && form.business_date !== getLocalIsoDate());

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleProtectedClose();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full sm:max-w-[500px] max-h-[calc(100dvh-0.75rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200/90 shadow-xl overflow-hidden focus:outline-none"
      >
        {/* Sticky Modal Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-slate-100 shrink-0 bg-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 id="tx-modal-title" className="text-base sm:text-lg font-bold tracking-tight text-brand-navy">
              {isEditing ? t("entry.editTitle") : t("entry.addTitle")}
            </h2>
            {isEditing && (
              <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                {t("entry.editingBadge")}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label={t("entry.closeModal")}
            onClick={handleProtectedClose}
            disabled={fieldsDisabled}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed p-1.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors duration-150"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          onKeyDown={handleFormKeyDown}
          noValidate
          className="flex flex-col flex-1 min-h-0"
        >
          {/* Scrollable Form Body */}
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3.5">
            {inlineNotice && (
              <div
                role="status"
                aria-live="polite"
                className="biz-panel-reveal rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs font-medium text-emerald-800 flex items-center gap-2"
              >
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                <span>{inlineNotice}</span>
              </div>
            )}

            {discardConfirmPending && !fieldsDisabled && (
              <div
                role="alert"
                className="biz-panel-reveal rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="font-medium">{t("entry.discardQuestion")}</span>
                <div className="flex items-center gap-2">
                  <button
                    ref={keepEditingBtnRef}
                    type="button"
                    onClick={() => setDiscardConfirmPending(false)}
                    className="min-h-[36px] rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    {t("entry.keepEditing")}
                  </button>
                  <button
                    type="button"
                    onClick={() => onClose?.()}
                    className="min-h-[36px] rounded-lg bg-amber-700 px-3 py-1.5 font-semibold text-white hover:bg-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    {t("entry.discard")}
                  </button>
                </div>
              </div>
            )}

            {/* Compact 3-segment Entry Classification Selector */}
            <div
              className="flex flex-wrap sm:flex-nowrap gap-1 rounded-xl bg-slate-100 p-1"
              role="group"
              aria-label={t("entry.classificationLabel")}
            >
              <button
                type="button"
                disabled={fieldsDisabled}
                aria-pressed={form.entryMode === "income"}
                onClick={() => handlePrimaryModeChange("income")}
                className={`flex-1 min-h-[42px] rounded-lg py-2 px-2 text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                  form.entryMode === "income"
                    ? "bg-brand-blue text-white shadow-xs"
                    : "text-slate-700 hover:text-slate-900 hover:bg-white/60"
                }`}
              >
                <ArrowDownLeft className="hidden min-[400px]:inline h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t("entry.incomeMode")}</span>
              </button>
              <button
                type="button"
                disabled={fieldsDisabled}
                aria-pressed={form.entryMode === "expense"}
                onClick={() => handlePrimaryModeChange("expense")}
                className={`flex-1 min-h-[42px] rounded-lg py-2 px-2 text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                  form.entryMode === "expense"
                    ? "bg-brand-blue text-white shadow-xs"
                    : "text-slate-700 hover:text-slate-900 hover:bg-white/60"
                }`}
              >
                <ArrowUpRight className="hidden min-[400px]:inline h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t("entry.expenseMode")}</span>
              </button>
              <button
                type="button"
                disabled={fieldsDisabled}
                aria-pressed={isMovementMode}
                onClick={() => handlePrimaryModeChange("cash_movement")}
                className={`flex-[1.35] min-h-[42px] rounded-lg py-2 px-2 text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                  isMovementMode
                    ? "bg-brand-navy text-white shadow-xs"
                    : "text-slate-700 hover:text-slate-900 hover:bg-white/60"
                }`}
              >
                <ArrowLeftRight className="hidden min-[420px]:inline h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t("entry.cashMovementMode")}</span>
              </button>
            </div>

            {/* Secondary Cash Movement Selector */}
            {isMovementMode && (
              <div className="biz-panel-reveal rounded-xl bg-slate-50/90 p-3 space-y-2.5">
                {[
                  { key: "in", title: t("entry.moneyIntoDrawer"), items: intoDrawerOptions, badgeArrow: ArrowDownLeft },
                  { key: "out", title: t("entry.moneyOutOfDrawer"), items: outOfDrawerOptions, badgeArrow: ArrowUpRight },
                ].map((group) => {
                  const DirIcon = group.badgeArrow;
                  return (
                    <div key={group.key} className="space-y-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1">
                        <DirIcon className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                        <span>{group.title}</span>
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {group.items.map((opt, itemIndex) => {
                          const SelectedIcon = MOVEMENT_ICON_MAP[opt.entryKind];
                          const isSelected = form.movementKind === opt.entryKind;
                          const textKeys = MOVEMENT_TEXT_KEYS[opt.entryKind];
                          return (
                            <button
                              ref={
                                group.key === "in" && itemIndex === 0
                                  ? firstMovementBtnRef
                                  : undefined
                              }
                              key={opt.entryKind}
                              type="button"
                              disabled={fieldsDisabled}
                              aria-pressed={isSelected}
                              onClick={() => handleSelectMovementKind(opt.entryKind)}
                              className={`text-left rounded-xl border p-2.5 transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-start gap-2.5 ${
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
                                    {textKeys ? t(textKeys.label) : opt.label}
                                  </span>
                                  {isSelected && (
                                    <Check className="h-3.5 w-3.5 text-brand-blue shrink-0" aria-hidden="true" />
                                  )}
                                </div>
                                <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                                  {textKeys ? t(textKeys.helper) : opt.helper}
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

            {/* 1. Prominent Amount in ETB */}
            <div>
              <label htmlFor="tx-amount" className="block text-sm font-semibold text-slate-800 mb-1.5">
                {t("entry.amountLabel")} <span className="text-red-600" aria-hidden="true">*</span>
              </label>
              <div
                className={`flex items-center rounded-xl border-2 bg-white transition-colors duration-150 focus-within:ring-2 focus-within:ring-brand-blue/20 ${
                  fieldsDisabled
                    ? "bg-slate-100 border-slate-200"
                    : errors.amount
                      ? "border-red-500 focus-within:border-red-500"
                      : "border-slate-300 focus-within:border-brand-blue"
                }`}
              >
                <span className="pl-3.5 pr-2 text-xs sm:text-sm font-bold tracking-wide text-slate-500 select-none shrink-0">
                  {CURRENCY_CODE}
                </span>
                <input
                  ref={amountInputRef}
                  id="tx-amount"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  required
                  disabled={fieldsDisabled}
                  aria-invalid={Boolean(errors.amount)}
                  aria-describedby={errors.amount ? "tx-amount-error" : undefined}
                  value={form.amount}
                  onChange={(e) => {
                    setForm({ ...form, amount: e.target.value });
                    if (errors.amount) setErrors({ ...errors, amount: "" });
                  }}
                  placeholder="0.00"
                  className="w-full bg-transparent pr-3.5 py-2.5 text-xl sm:text-2xl font-bold tracking-tight tabular-nums text-slate-900 placeholder:text-slate-300 disabled:text-slate-600 focus:outline-none"
                />
              </div>
              {errors.amount && (
                <p id="tx-amount-error" role="alert" className="mt-1 text-xs text-red-600 font-medium">
                  {errors.amount}
                </p>
              )}
            </div>

            {/* 2. Description */}
            <div>
              <label htmlFor="tx-description" className="block text-sm font-medium text-slate-800 mb-1.5">
                {t("entry.descriptionLabel")} <span className="text-red-600" aria-hidden="true">*</span>
              </label>
              <input
                ref={descriptionInputRef}
                id="tx-description"
                type="text"
                maxLength={255}
                required
                disabled={fieldsDisabled}
                aria-invalid={Boolean(errors.description)}
                aria-describedby={errors.description ? "tx-description-error" : undefined}
                value={form.description}
                onChange={(e) => {
                  setForm({ ...form, description: e.target.value });
                  if (errors.description) setErrors({ ...errors, description: "" });
                }}
                placeholder={
                  isMovementMode
                    ? t("entry.descriptionPlaceholderMovement")
                    : isCreditSaleActive
                      ? t("entry.descriptionPlaceholderCredit")
                      : form.entryMode === "expense"
                        ? t("entry.descriptionPlaceholderExpense")
                        : t("entry.descriptionPlaceholderIncome")
                }
                className={`w-full rounded-xl border px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                  errors.description
                    ? "border-red-500 focus:border-red-500"
                    : "border-slate-300 focus:border-brand-blue"
                }`}
              />
              {errors.description && (
                <p id="tx-description-error" role="alert" className="mt-1 text-xs text-red-600 font-medium">
                  {errors.description}
                </p>
              )}
            </div>

            {/* Pay later / Credit (Dubé) toggle — Income only (never a payment method) */}
            {!isEditing && form.entryMode === "income" && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 space-y-2.5">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={fieldsDisabled}
                    checked={isCreditMode}
                    onChange={(e) => {
                      setIsCreditMode(e.target.checked);
                      setErrors((prev) => ({
                        ...prev,
                        customerId: "",
                        initialPaidAmount: "",
                        dueDate: "",
                      }));
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-amber-400 text-brand-blue focus:ring-brand-blue"
                  />
                  <span className="min-w-0">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-amber-950">
                      <HandCoins className="h-4 w-4 text-amber-800 shrink-0" aria-hidden="true" />
                      <span>{t("entry.payLaterToggle")}</span>
                    </span>
                    <span className="block text-xs text-amber-900 mt-0.5">
                      {t("entry.payLaterDesc")}
                    </span>
                  </span>
                </label>

                {isCreditSaleActive && (
                  <div className="biz-panel-reveal pt-2 border-t border-amber-200/70 space-y-2.5">
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label htmlFor="tx-credit-customer" className="text-xs font-semibold text-slate-800">
                          {t("entry.selectCustomer")} <span className="text-red-600">*</span>
                        </label>
                        <button
                          type="button"
                          disabled={fieldsDisabled}
                          onClick={() => {
                            setShowQuickCustomer((prev) => !prev);
                            setQuickCustError("");
                          }}
                          className="text-xs font-semibold text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                        >
                          {t("entry.newCustomerInline")}
                        </button>
                      </div>
                      <select
                        id="tx-credit-customer"
                        disabled={fieldsDisabled || customersLoading}
                        value={customerId}
                        aria-invalid={Boolean(errors.customerId)}
                        onChange={(e) => {
                          setCustomerId(e.target.value);
                          if (errors.customerId) setErrors((prev) => ({ ...prev, customerId: "" }));
                        }}
                        className={`w-full rounded-xl border bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                          errors.customerId ? "border-red-500" : "border-slate-300"
                        }`}
                      >
                        <option value="">{t("entry.chooseCustomerPlaceholder")}</option>
                        {customers.map((c) => (
                          <option key={c.id} value={String(c.id)}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      {errors.customerId && (
                        <p role="alert" className="mt-1 text-xs text-red-600 font-medium">
                          {errors.customerId}
                        </p>
                      )}
                    </div>

                    {showQuickCustomer && (
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 space-y-2">
                        <input
                          type="text"
                          value={quickCustName}
                          onChange={(e) => setQuickCustName(e.target.value)}
                          placeholder={t("entry.newCustomerName")}
                          aria-label={t("entry.newCustomerName")}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="tel"
                          value={quickCustPhone}
                          onChange={(e) => setQuickCustPhone(e.target.value)}
                          placeholder={t("entry.newCustomerPhone")}
                          aria-label={t("entry.newCustomerPhone")}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                        />
                        {quickCustError && <p role="alert" className="text-xs text-red-600">{quickCustError}</p>}
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setShowQuickCustomer(false)}
                            className="rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700"
                          >
                            {t("common.cancel")}
                          </button>
                          <button
                            type="button"
                            disabled={quickCustBusy}
                            onClick={handleQuickCreateCustomer}
                            className="rounded bg-brand-navy px-2.5 py-1 text-xs font-semibold text-white"
                          >
                            {quickCustBusy ? t("entry.creatingCustomer") : t("entry.createCustomerBtn")}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="tx-initial-paid" className="block text-xs font-semibold text-slate-800 mb-1">
                          {t("entry.paidImmediately")}
                        </label>
                        <input
                          id="tx-initial-paid"
                          type="text"
                          inputMode="decimal"
                          disabled={fieldsDisabled}
                          value={initialPaidAmount}
                          onChange={(e) => {
                            setInitialPaidAmount(e.target.value);
                            if (errors.initialPaidAmount) {
                              setErrors((prev) => ({ ...prev, initialPaidAmount: "" }));
                            }
                          }}
                          placeholder="0.00"
                          className={`w-full rounded-xl border bg-white px-3 py-2 text-sm tabular-nums ${
                            errors.initialPaidAmount ? "border-red-500" : "border-slate-300"
                          }`}
                        />
                        {errors.initialPaidAmount && (
                          <p role="alert" className="mt-1 text-xs text-red-600">
                            {errors.initialPaidAmount}
                          </p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="tx-due-date" className="block text-xs font-semibold text-slate-800 mb-1">
                          {t("entry.dueDateOptional")}
                        </label>
                        <input
                          id="tx-due-date"
                          type="date"
                          min={form.business_date || undefined}
                          disabled={fieldsDisabled}
                          value={dueDate}
                          onChange={(e) => {
                            setDueDate(e.target.value);
                            if (errors.dueDate) setErrors((prev) => ({ ...prev, dueDate: "" }));
                          }}
                          className={`w-full rounded-xl border bg-white px-3 py-2 text-sm ${
                            errors.dueDate ? "border-red-500" : "border-slate-300"
                          }`}
                        />
                        {errors.dueDate && (
                          <p role="alert" className="mt-1 text-xs text-red-600">
                            {errors.dueDate}
                          </p>
                        )}
                      </div>
                    </div>

                    {initialPaidAmount.trim() !== "" && !ZERO_AMOUNT_REGEX.test(initialPaidAmount.trim()) && (
                      <div>
                        <span className="block text-xs font-semibold text-slate-800 mb-1">
                          {t("entry.immediateMethod")}
                        </span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {PAYMENT_OPTIONS.map(({ value, labelKey, Icon }) => (
                            <button
                              key={value}
                              type="button"
                              disabled={fieldsDisabled}
                              aria-pressed={initialPaidMethod === value}
                              onClick={() => setInitialPaidMethod(value)}
                              className={`min-h-[38px] rounded-xl border px-2 py-1.5 text-xs font-semibold inline-flex items-center justify-center gap-1 ${
                                initialPaidMethod === value
                                  ? "border-brand-blue bg-blue-50 text-brand-navy"
                                  : "border-slate-200 bg-white text-slate-700"
                              }`}
                            >
                              <Icon className="hidden min-[420px]:inline h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span>{t(labelKey)}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {(() => {
                      const prev = computeCreditSalePreview(
                        form.amount,
                        initialPaidAmount,
                        initialPaidMethod
                      );
                      if (!prev) return null;
                      return (
                        <div className="rounded-lg bg-white border border-amber-200 p-2.5 text-xs space-y-1">
                          <p className="font-semibold text-brand-navy">{t("entry.previewTitle")}</p>
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600">{t("entry.previewSaleRecognized")}</span>
                            <span className="font-semibold tabular-nums">{formatMoney(prev.saleAmount)}</span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600">{t("entry.previewPaidNow")}</span>
                            <span className="font-semibold text-emerald-700 tabular-nums">{formatMoney(prev.paidNow)}</span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600">{t("entry.previewOutstanding")}</span>
                            <span className="font-bold text-amber-800 tabular-nums">{formatMoney(prev.outstanding)}</span>
                          </div>
                          <div className="flex justify-between gap-2 pt-1 border-t border-slate-100">
                            <span className="text-slate-600">{t("entry.previewDrawerImpact")}</span>
                            <span className="font-semibold tabular-nums">+{formatMoney(prev.drawerImpact)}</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}

            {/* 3 & 4. Category and Payment Method (Operating Income/Expense only) */}
            {!isMovementMode && (
              <div className="space-y-3">
                <div>
                  <label htmlFor="tx-category" className="block text-sm font-medium text-slate-800 mb-1.5">
                    {t("entry.categoryLabel")}
                  </label>
                  <select
                    id="tx-category"
                    disabled={fieldsDisabled}
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {CATEGORY_KEY_MAP[cat] ? t(CATEGORY_KEY_MAP[cat]) : cat}
                      </option>
                    ))}
                  </select>
                </div>

                {!isCreditSaleActive && (
                  <div>
                    <span id="tx-method-label" className="block text-sm font-medium text-slate-800 mb-1.5">
                      {t("entry.paymentMethodLabel")}
                    </span>
                    <div
                      role="group"
                      aria-labelledby="tx-method-label"
                      className="grid grid-cols-3 gap-1.5"
                    >
                      {PAYMENT_OPTIONS.map(({ value, labelKey, Icon }) => {
                        const selected = form.payment_method === value;
                        return (
                          <button
                            key={value}
                            type="button"
                            disabled={fieldsDisabled}
                            aria-pressed={selected}
                            onClick={() => setForm({ ...form, payment_method: value })}
                            className={`min-h-[42px] rounded-xl border px-1.5 sm:px-2 py-2 text-[11px] min-[390px]:text-xs font-semibold inline-flex items-center justify-center gap-1 sm:gap-1.5 transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                              selected
                                ? "border-brand-blue bg-blue-50/80 text-brand-navy ring-1 ring-brand-blue/30"
                                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                            }`}
                          >
                            <Icon className="hidden min-[420px]:inline h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="whitespace-nowrap">{t(labelKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 5. Business Date and Time */}
            <div className="grid grid-cols-1 min-[340px]:grid-cols-2 gap-2.5">
              <div>
                <div className="flex items-center justify-between gap-1.5 mb-1.5">
                  <label htmlFor="tx-date" className="text-sm font-medium text-slate-800">
                    {t("entry.businessDateLabel")}
                  </label>
                  {isHistoricalDate && (
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      {t("entry.historicalBadge")}
                    </span>
                  )}
                </div>
                <input
                  ref={dateInputRef}
                  id="tx-date"
                  type="date"
                  required
                  disabled={fieldsDisabled}
                  aria-invalid={Boolean(errors.business_date)}
                  aria-describedby={errors.business_date ? "tx-date-error" : undefined}
                  value={form.business_date}
                  onChange={(e) => {
                    setForm({ ...form, business_date: e.target.value });
                    if (errors.business_date) setErrors({ ...errors, business_date: "" });
                  }}
                  className={`w-full rounded-xl border px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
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
                  {t("entry.timeLabel")}
                </label>
                <input
                  ref={timeInputRef}
                  id="tx-time"
                  type="time"
                  required
                  disabled={fieldsDisabled}
                  aria-invalid={Boolean(errors.transaction_time)}
                  aria-describedby={errors.transaction_time ? "tx-time-error" : undefined}
                  value={form.transaction_time}
                  onChange={(e) => {
                    setForm({ ...form, transaction_time: e.target.value });
                    if (errors.transaction_time) setErrors({ ...errors, transaction_time: "" });
                  }}
                  className={`w-full rounded-xl border px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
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

            {/* Concise Drawer Impact Hint */}
            <div className="rounded-xl bg-blue-50/70 px-3 py-2 text-xs text-brand-navy flex items-start gap-2">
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
                  <span>{t("entry.confirmReclassifyTitle")}</span>
                </p>
                <p>
                  {boundaryInfo.toOperating
                    ? t("entry.reclassifyToOperating")
                    : t("entry.reclassifyToMovement")}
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
          </div>

          {/* Sticky Modal Footer Action Area */}
          <div
            className={`shrink-0 border-t border-slate-100 bg-white px-4 sm:px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${
              !isUncertain && !isEditing
                ? "grid grid-cols-2 min-[380px]:flex min-[380px]:flex-wrap min-[380px]:items-center min-[380px]:justify-end gap-2"
                : "flex flex-wrap items-center justify-end gap-2"
            }`}
          >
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
                          serverError || t("recovery.uncertainSave"),
                      });
                    }
                    if (typeof onReviewLedger === "function") {
                      onReviewLedger();
                    } else {
                      onClose?.();
                    }
                  }}
                  disabled={saving}
                  className="rounded-xl border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors duration-150"
                >
                  {t("entry.checkTransactions")}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-4 py-2 text-xs sm:text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors duration-150 inline-flex items-center justify-center gap-2"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{saving ? t("entry.retrying") : t("entry.retrySaving")}</span>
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
                  className="rounded-xl border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors duration-150"
                >
                  {reclassifyConfirmPending ? t("common.back") : t("common.cancel")}
                </button>

                {!isEditing && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => submitEntry({ addAnother: true })}
                    className="rounded-xl border border-brand-blue/40 bg-white hover:bg-blue-50/70 disabled:opacity-60 px-3 py-2 text-xs sm:text-sm font-semibold text-brand-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors duration-150 whitespace-nowrap"
                  >
                    {t("entry.saveAndAddAnother")}
                  </button>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className={`rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-4 sm:px-5 py-2 text-xs sm:text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors duration-150 inline-flex items-center justify-center gap-2 ${
                    !isEditing ? "col-span-2 min-[380px]:col-span-1" : ""
                  }`}
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>
                    {saving
                      ? isEditing
                        ? t("entry.savingChanges")
                        : t("common.saving")
                      : isEditing
                        ? reclassifyConfirmPending
                          ? t("entry.confirmChange")
                          : t("common.saveChanges")
                        : isMovementMode
                          ? t("entry.saveMovement")
                          : isCreditSaleActive
                            ? t("entry.saveCreditSale")
                            : t("entry.saveTransaction")}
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

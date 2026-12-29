import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Banknote, CreditCard, Info, Loader2, Smartphone, X } from "lucide-react";
import { authApi } from "../../api/authApi";
import { getCookie } from "../../api/client";
import { creditApi } from "../../api/creditApi";
import { useAuth } from "../../context/AuthContext";
import { useI18n } from "../../context/I18nContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";
import { computeRepaymentPreview } from "../../utils/creditMath";
import { CURRENCY_CODE, getLocalIsoDate } from "../../utils/formatters";
import { getCurrentLocalTimeHHMM } from "../../utils/transactionEntry";
import {
  classifyCreationError,
  executeSessionPinnedCreation,
  generateIdempotencyKey,
  isAttemptOwnedByCurrentUser,
} from "../../utils/transactionSubmission";

const AMOUNT_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;
const ZERO_REGEX = /^0+(?:\.0{1,2})?$/;

export default function RepaymentModal({
  open,
  sale,
  defaultBusinessDate,
  onClose,
  onRecorded,
}) {
  const { user, refreshUser } = useAuth();
  const { t, tError, formatDate, formatMoney } = useI18n();

  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [businessDate, setBusinessDate] = useState(defaultBusinessDate || getLocalIsoDate());
  const [txTime, setTxTime] = useState(getCurrentLocalTimeHHMM());
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState(null);
  const [isUncertain, setIsUncertain] = useState(false);

  const containerRef = useRef(null);
  const amountInputRef = useRef(null);
  const submitInFlightRef = useRef(false);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;

  const isOpen = Boolean(open && sale);
  const fieldsDisabled = saving || isUncertain;

  useModalAccessibility({
    isOpen,
    onClose,
    disabled: fieldsDisabled,
    containerRef,
    initialFocusRef: amountInputRef,
  });

  useEffect(() => {
    if (!isOpen) return;
    setAmount("");
    setPaymentMethod("cash");
    const todayDefault = defaultBusinessDate || getLocalIsoDate();
    setBusinessDate(todayDefault < sale.business_date ? sale.business_date : todayDefault);
    setTxTime(getCurrentLocalTimeHHMM());
    setDescription("");
    setErrors({});
    setServerError("");
    setPendingAttempt(null);
    setIsUncertain(false);
    setSaving(false);
    submitInFlightRef.current = false;
  }, [isOpen, sale, defaultBusinessDate]);

  if (!isOpen) return null;

  const preview = computeRepaymentPreview(sale.outstanding_amount, amount, paymentMethod);
  const PAYMENT_OPTS = [
    { value: "cash", label: t("dashboard.cashChannel"), Icon: Banknote },
    { value: "card", label: t("dashboard.cardChannel"), Icon: CreditCard },
    { value: "mobile_money", label: t("dashboard.mobileMoneyChannel"), Icon: Smartphone },
  ];

  function validate() {
    const next = {};
    const trimmed = amount.trim();
    if (!AMOUNT_REGEX.test(trimmed) || ZERO_REGEX.test(trimmed)) {
      next.amount = t("validation.positiveAmount");
    } else if (preview?.exceeds) {
      next.amount = t("validation.repaymentExceedsRemaining");
    }
    if (!businessDate) {
      next.businessDate = t("validation.dateRequired");
    } else if (businessDate < sale.business_date) {
      next.businessDate = t("validation.repaymentBeforeSale");
    }
    if (!txTime) {
      next.txTime = t("validation.timeRequired");
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitInFlightRef.current || saving) return;
    setServerError("");

    let attempt = pendingAttempt;
    if (!attempt || !isUncertain) {
      if (!validate()) return;
      let idempotencyKey;
      try {
        idempotencyKey = generateIdempotencyKey();
      } catch {
        setServerError(t("recovery.cryptoUnavailable"));
        return;
      }
      attempt = {
        idempotencyKey,
        ownerUserId: activeUserIdRef.current,
        payload: Object.freeze({
          amount: amount.trim(),
          payment_method: paymentMethod,
          business_date: businessDate,
          transaction_time: txTime,
          description: description.trim() || null,
        }),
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
      setIsUncertain(false);
      return;
    }

    submitInFlightRef.current = true;
    setSaving(true);
    try {
      const created = await executeSessionPinnedCreation({
        requestOwnerId: attempt.ownerUserId,
        readCsrfToken: () => getCookie("csrf_token"),
        getMe: () => authApi.getMe(),
        createTransaction: ({ csrfToken }) =>
          creditApi.recordRepayment(sale.id, attempt.payload, {
            idempotencyKey: attempt.idempotencyKey,
            csrfToken,
          }),
        onSessionChanged: async () => {
          await refreshUser();
        },
      });
      setPendingAttempt(null);
      setIsUncertain(false);
      await onRecorded?.(created);
      onClose?.();
    } catch (err) {
      const classified = classifyCreationError(err, isUncertain);
      if (classified.kind === "auth") {
        setPendingAttempt(null);
        setIsUncertain(false);
        setServerError(t("recovery.sessionExpired"));
        refreshUser?.();
      } else if (classified.preserveAttempt) {
        setIsUncertain(true);
        setServerError(isUncertain ? t("recovery.uncertainRetryStill") : t("recovery.uncertainSave"));
      } else {
        setPendingAttempt(null);
        setIsUncertain(false);
        setServerError(tError(err));
      }
    } finally {
      submitInFlightRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="repay-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !fieldsDisabled) onClose?.();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full sm:max-w-[480px] max-h-[calc(100dvh-1rem)] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 shrink-0">
          <div className="min-w-0">
            <h2 id="repay-modal-title" className="text-base sm:text-lg font-bold text-brand-navy">
              {t("credit.recordRepayment")}
            </h2>
            <p className="text-xs text-slate-600 truncate">
              {sale.customer_name} · {sale.description}
            </p>
          </div>
          <button
            type="button"
            disabled={fieldsDisabled}
            aria-label={t("common.close")}
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:bg-slate-100 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
            <dl className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1.5 text-xs sm:text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-600">{t("credit.saleAmount")}</dt>
                <dd className="font-semibold tabular-nums text-slate-900">
                  {formatMoney(sale.original_amount)}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-600">{t("credit.previouslyPaid")}</dt>
                <dd className="font-semibold tabular-nums text-emerald-700">
                  {formatMoney(sale.paid_amount)}
                </dd>
              </div>
              <div className="flex justify-between gap-2 pt-1.5 border-t border-slate-200/80">
                <dt className="font-semibold text-slate-900">{t("credit.remainingBalance")}</dt>
                <dd className="font-bold tabular-nums text-amber-800">
                  {formatMoney(sale.outstanding_amount)}
                </dd>
              </div>
            </dl>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="repay-amount" className="text-sm font-semibold text-slate-800">
                  {t("credit.newRepaymentAmount")} <span className="text-red-600">*</span>
                </label>
                <button
                  type="button"
                  disabled={fieldsDisabled}
                  onClick={() => {
                    setAmount(String(sale.outstanding_amount));
                    setErrors((prev) => ({ ...prev, amount: "" }));
                  }}
                  className="text-xs font-semibold text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                >
                  {formatMoney(sale.outstanding_amount)}
                </button>
              </div>
              <div
                className={`flex items-center rounded-xl border-2 bg-white focus-within:ring-2 focus-within:ring-brand-blue/20 ${
                  errors.amount ? "border-red-500" : "border-slate-300 focus-within:border-brand-blue"
                }`}
              >
                <span className="pl-3.5 pr-2 text-xs font-bold text-slate-500">{CURRENCY_CODE}</span>
                <input
                  ref={amountInputRef}
                  id="repay-amount"
                  type="text"
                  inputMode="decimal"
                  disabled={fieldsDisabled}
                  aria-invalid={Boolean(errors.amount)}
                  aria-describedby={errors.amount ? "repay-amount-error" : undefined}
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    if (errors.amount) setErrors((prev) => ({ ...prev, amount: "" }));
                  }}
                  placeholder="0.00"
                  className="w-full bg-transparent pr-3.5 py-2.5 text-xl font-bold tabular-nums text-slate-900 focus:outline-none"
                />
              </div>
              {errors.amount && (
                <p id="repay-amount-error" role="alert" className="mt-1 text-xs text-red-600 font-medium">
                  {errors.amount}
                </p>
              )}
            </div>

            <div>
              <span id="repay-method-label" className="block text-sm font-medium text-slate-800 mb-1.5">
                {t("common.paymentMethod")}
              </span>
              <div role="group" aria-labelledby="repay-method-label" className="grid grid-cols-3 gap-1.5">
                {PAYMENT_OPTS.map(({ value, label, Icon }) => {
                  const selected = paymentMethod === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      disabled={fieldsDisabled}
                      aria-pressed={selected}
                      onClick={() => setPaymentMethod(value)}
                      className={`min-h-[42px] rounded-xl border px-2 py-2 text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                        selected
                          ? "border-brand-blue bg-blue-50/80 text-brand-navy ring-1 ring-brand-blue/30"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <Icon className="hidden min-[400px]:inline h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="repay-date" className="block text-sm font-medium text-slate-800 mb-1">
                  {t("entry.businessDateLabel")}
                </label>
                <input
                  id="repay-date"
                  type="date"
                  min={sale.business_date}
                  disabled={fieldsDisabled}
                  value={businessDate}
                  onChange={(e) => {
                    setBusinessDate(e.target.value);
                    if (errors.businessDate) setErrors((prev) => ({ ...prev, businessDate: "" }));
                  }}
                  className={`w-full rounded-xl border px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                    errors.businessDate ? "border-red-500" : "border-slate-300 focus:border-brand-blue"
                  }`}
                />
                {errors.businessDate && (
                  <p role="alert" className="mt-1 text-xs text-red-600">
                    {errors.businessDate}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="repay-time" className="block text-sm font-medium text-slate-800 mb-1">
                  {t("entry.timeLabel")}
                </label>
                <input
                  id="repay-time"
                  type="time"
                  disabled={fieldsDisabled}
                  value={txTime}
                  onChange={(e) => setTxTime(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
                />
              </div>
            </div>

            {preview && (
              <div className="rounded-xl bg-blue-50/70 border border-blue-100 p-3 space-y-1 text-xs text-brand-navy">
                <div className="flex justify-between gap-2">
                  <span>{t("credit.balanceAfter")}</span>
                  <span className="font-bold tabular-nums">{formatMoney(preview.remainingAfter)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>{t("entry.previewDrawerImpact")}</span>
                  <span className="font-semibold tabular-nums">
                    {paymentMethod === "cash" && preview.valid
                      ? `+${formatMoney(preview.drawerIncrease)}`
                      : formatMoney("0.00")}
                  </span>
                </div>
              </div>
            )}

            <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 flex items-start gap-2">
              <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {t("credit.repaymentNote")} ({formatDate(sale.business_date)})
              </span>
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
                {isUncertain && <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />}
                <span>{serverError}</span>
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-slate-100 px-5 py-3 flex items-center justify-end gap-2 bg-white">
            <button
              type="button"
              disabled={fieldsDisabled}
              onClick={onClose}
              className="min-h-[42px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-5 py-2 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue inline-flex items-center gap-2"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>
                {saving
                  ? isUncertain
                    ? t("entry.retrying")
                    : t("common.saving")
                  : isUncertain
                    ? t("entry.retrySaving")
                    : t("credit.saveRepayment")}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

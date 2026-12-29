import { useEffect, useRef, useState } from "react";
import { Ban, Loader2, Pencil, RotateCcw, X } from "lucide-react";
import { creditApi } from "../../api/creditApi";
import { useI18n } from "../../context/I18nContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";
import { PaymentMethodBadge } from "../common/Badge";

const AMOUNT_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

export default function CreditSaleDetailModal({
  open,
  sale,
  onClose,
  onUpdated,
  onRequestRepayment,
}) {
  const { t, tError, formatDate, formatMoney, formatTime } = useI18n();
  const [editing, setEditing] = useState(false);
  const [editDesc, setEditDesc] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [voidingSale, setVoidingSale] = useState(false);
  const [voidingRepaymentId, setVoidingRepaymentId] = useState(null);
  const [voidReason, setVoidReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const containerRef = useRef(null);
  const closeBtnRef = useRef(null);
  const isOpen = Boolean(open && sale);

  useModalAccessibility({
    isOpen,
    onClose,
    disabled: busy,
    containerRef,
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    if (!isOpen) return;
    setEditing(false);
    setEditDesc(sale.description || "");
    setEditAmount(String(sale.original_amount || ""));
    setEditDueDate(sale.due_date || "");
    setVoidingSale(false);
    setVoidingRepaymentId(null);
    setVoidReason("");
    setError("");
    setBusy(false);
  }, [isOpen, sale]);

  if (!isOpen) return null;

  const isVoided = sale.status === "voided";
  const canRepay = !isVoided && Number(sale.outstanding_amount) > 0;

  async function handleSaveEdit(e) {
    e.preventDefault();
    setError("");
    if (!editDesc.trim()) {
      setError(t("validation.descriptionRequired"));
      return;
    }
    if (!AMOUNT_REGEX.test(editAmount.trim())) {
      setError(t("validation.positiveAmount"));
      return;
    }
    if (editDueDate && editDueDate < sale.business_date) {
      setError(t("validation.dueDateBeforeSale"));
      return;
    }
    setBusy(true);
    try {
      const updated = await creditApi.updateSale(sale.id, {
        description: editDesc.trim(),
        amount: editAmount.trim(),
        due_date: editDueDate || null,
        clear_due_date: !editDueDate,
      });
      setEditing(false);
      await onUpdated?.(updated, t("credit.saleUpdated"));
    } catch (err) {
      setError(tError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmVoidSale() {
    setBusy(true);
    setError("");
    try {
      const updated = await creditApi.voidSale(sale.id, voidReason.trim());
      setVoidingSale(false);
      setVoidReason("");
      await onUpdated?.(updated, t("credit.saleVoided"));
    } catch (err) {
      setError(tError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmVoidRepayment(repId) {
    setBusy(true);
    setError("");
    try {
      await creditApi.voidRepayment(repId, voidReason.trim());
      setVoidingRepaymentId(null);
      setVoidReason("");
      await onUpdated?.(null, t("credit.repaymentVoided"));
    } catch (err) {
      setError(tError(err));
    } finally {
      setBusy(false);
    }
  }

  const statusBadgeMap = {
    voided: "bg-slate-100 text-slate-600 border-slate-200",
    settled: "bg-emerald-50 text-emerald-700 border-emerald-200",
    overdue: "bg-red-50 text-red-700 border-red-200",
    partial: "bg-blue-50 text-brand-navy border-blue-200",
    unpaid: "bg-amber-50 text-amber-900 border-amber-200",
  };
  const statusLabelKeyMap = {
    voided: "credit.statusBadgeVoided",
    settled: "credit.statusBadgeSettled",
    overdue: "credit.statusBadgeOverdue",
    partial: "credit.statusBadgePartial",
    unpaid: "credit.statusBadgeUnpaid",
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="credit-sale-detail-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose?.();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full sm:max-w-lg max-h-[calc(100dvh-1rem)] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 shrink-0">
          <div className="min-w-0">
            <h2 id="credit-sale-detail-title" className="text-base sm:text-lg font-bold text-brand-navy">
              {t("credit.saleDetailsTitle")}
            </h2>
            <p className="text-xs text-slate-600 truncate">
              {sale.customer_name} · #{sale.id}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            disabled={busy}
            aria-label={t("common.close")}
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:bg-slate-100 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900 break-words">
                {sale.description}
              </span>
              <span
                className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold shrink-0 ${
                  statusBadgeMap[sale.payment_status] || statusBadgeMap.unpaid
                }`}
              >
                {t(statusLabelKeyMap[sale.payment_status] || "credit.statusBadgeUnpaid")}
              </span>
            </div>
            <dl className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200/70 text-xs">
              <div>
                <dt className="text-slate-500">{t("credit.saleAmount")}</dt>
                <dd className="font-bold tabular-nums text-slate-900 mt-0.5">
                  {formatMoney(sale.original_amount)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">{t("credit.totalRepaid")}</dt>
                <dd className="font-bold tabular-nums text-emerald-700 mt-0.5">
                  {formatMoney(sale.paid_amount)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">{t("credit.remainingBalance")}</dt>
                <dd className="font-bold tabular-nums text-amber-800 mt-0.5">
                  {formatMoney(sale.outstanding_amount)}
                </dd>
              </div>
            </dl>
            <p className="text-xs text-slate-600 pt-1">
              {t("common.date")}: {formatDate(sale.business_date)} ({formatTime(sale.transaction_time)}) ·{" "}
              {t("credit.dueDate")}: {sale.due_date ? formatDate(sale.due_date) : t("credit.noDueDate")}
            </p>
            {isVoided && sale.void_reason && (
              <p className="text-xs text-slate-600 italic">{sale.void_reason}</p>
            )}
          </div>

          {error && (
            <p role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </p>
          )}

          {editing && !isVoided && (
            <form onSubmit={handleSaveEdit} className="rounded-xl border border-blue-200 bg-blue-50/40 p-3.5 space-y-3">
              <div>
                <label htmlFor="edit-sale-desc" className="block text-xs font-semibold text-slate-700 mb-1">
                  {t("common.description")}
                </label>
                <input
                  id="edit-sale-desc"
                  type="text"
                  maxLength={255}
                  disabled={busy}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="edit-sale-amount" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t("credit.saleAmount")}
                  </label>
                  <input
                    id="edit-sale-amount"
                    type="text"
                    inputMode="decimal"
                    disabled={busy}
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="edit-sale-due" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t("credit.dueDate")}
                  </label>
                  <input
                    id="edit-sale-due"
                    type="date"
                    min={sale.business_date}
                    disabled={busy}
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditing(false)}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[36px] rounded-lg bg-brand-blue px-3.5 py-1.5 text-xs font-semibold text-white inline-flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{t("common.saveChanges")}</span>
                </button>
              </div>
            </form>
          )}

          {voidingSale && (
            <div className="rounded-xl border border-red-200 bg-red-50/70 p-3.5 space-y-2.5">
              <p className="text-xs font-bold text-red-900">{t("credit.voidSaleConfirmTitle")}</p>
              <p className="text-xs text-red-800">{t("credit.voidSaleConfirmDesc")}</p>
              <input
                type="text"
                maxLength={255}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder={t("credit.voidReasonLabel")}
                aria-label={t("credit.voidReasonLabel")}
                className="w-full rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setVoidingSale(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleConfirmVoidSale}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white inline-flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{t("credit.confirmReverse")}</span>
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-brand-navy">
              {t("credit.repaymentHistory")}
            </h3>
            {(!sale.repayments || sale.repayments.length === 0) ? (
              <p className="text-xs text-slate-500">{t("credit.noRepaymentsYet")}</p>
            ) : (
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {sale.repayments.map((rep) => {
                  const repVoided = rep.status === "voided";
                  return (
                    <div key={rep.id} className="p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`text-sm font-bold tabular-nums ${
                                repVoided ? "text-slate-400 line-through" : "text-emerald-700"
                              }`}
                            >
                              {formatMoney(rep.amount)}
                            </span>
                            <PaymentMethodBadge method={rep.payment_method} />
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                              {rep.is_initial_payment
                                ? t("credit.initialPaymentBadge")
                                : t("credit.subsequentPaymentBadge")}
                            </span>
                            {repVoided && (
                              <span className="inline-flex items-center gap-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                <Ban className="h-2.5 w-2.5" aria-hidden="true" />
                                {t("credit.statusBadgeVoided")}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {formatDate(rep.business_date)} · {formatTime(rep.transaction_time)}
                          </p>
                          {repVoided && rep.void_reason && (
                            <p className="text-xs text-slate-500 italic">{rep.void_reason}</p>
                          )}
                        </div>
                        {!repVoided && !isVoided && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setVoidingSale(false);
                              setVoidingRepaymentId(rep.id);
                              setVoidReason("");
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t("credit.voidRepayment")}</span>
                          </button>
                        )}
                      </div>

                      {voidingRepaymentId === rep.id && (
                        <div className="rounded-lg border border-red-200 bg-red-50/70 p-2.5 space-y-2">
                          <p className="text-xs font-semibold text-red-900">
                            {t("credit.voidRepaymentConfirmTitle")}
                          </p>
                          <p className="text-[11px] text-red-800">
                            {t("credit.voidRepaymentConfirmDesc")}
                          </p>
                          <input
                            type="text"
                            maxLength={255}
                            value={voidReason}
                            onChange={(e) => setVoidReason(e.target.value)}
                            placeholder={t("credit.voidReasonLabel")}
                            className="w-full rounded border border-red-200 bg-white px-2.5 py-1 text-xs"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setVoidingRepaymentId(null)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
                            >
                              {t("common.cancel")}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleConfirmVoidRepayment(rep.id)}
                              className="rounded bg-red-600 px-2.5 py-1 text-xs font-semibold text-white"
                            >
                              {t("credit.confirmReverse")}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 border-t border-slate-100 px-5 py-3 flex flex-wrap items-center justify-between gap-2 bg-white">
          <div className="flex items-center gap-2">
            {!isVoided && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setVoidingSale(false);
                    setEditing((prev) => !prev);
                  }}
                  className="min-h-[38px] rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("credit.editSale")}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setVoidingSale((prev) => !prev);
                    setVoidReason("");
                  }}
                  className="min-h-[38px] rounded-xl border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("credit.voidSale")}</span>
                </button>
              </>
            )}
          </div>

          {canRepay && (
            <button
              type="button"
              onClick={() => {
                onClose?.();
                onRequestRepayment?.(sale);
              }}
              className="min-h-[38px] rounded-xl bg-brand-blue hover:bg-brand-blueHover px-4 py-1.5 text-xs font-semibold text-white"
            >
              {t("credit.recordRepayment")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

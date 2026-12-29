import { useRef } from "react";
import { Info, Loader2, Pencil, Trash2, X } from "lucide-react";
import { Link } from "react-router-dom";
import { useI18n } from "../../context/I18nContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";
import {
  getSignedAmountSpec,
  resolveTransactionClassification,
} from "../../utils/transactionClassification";
import { CategoryBadge, PaymentMethodBadge, StatusBadge, TypeLabel } from "../common/Badge";

function getAmountTextClass(tone, isVoided) {
  if (isVoided) return "text-slate-400 line-through";
  if (tone === "income") return "text-emerald-700";
  if (tone === "expense") return "text-red-600";
  if (tone === "movement_in") return "text-brand-navy";
  if (tone === "movement_out") return "text-slate-900";
  if (tone === "credit_sale") return "text-amber-800";
  if (tone === "credit_repayment") return "text-indigo-700";
  return "text-slate-700";
}

export default function TransactionDetailModal({
  transaction,
  locked = false,
  loading = false,
  error = "",
  onClose,
  onEdit,
  onDelete,
}) {
  const { t, formatDate, formatMoney, formatTime } = useI18n();
  const containerRef = useRef(null);
  const closeBtnRef = useRef(null);
  const isOpen = Boolean(transaction || loading || error);

  useModalAccessibility({
    isOpen,
    onClose,
    containerRef,
    initialFocusRef: closeBtnRef,
  });

  if (!isOpen) return null;

  const cls = transaction ? resolveTransactionClassification(transaction) : null;
  const amountSpec = transaction ? getSignedAmountSpec(transaction) : null;
  const isCredit = Boolean(cls?.isCredit);
  const isVoided = transaction?.status === "Voided";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-detail-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-xl p-5 sm:p-6 focus:outline-none"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="tx-detail-title" className="text-lg font-bold text-slate-900">
            {t("transactions.detailsTitle")}
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label={t("common.close")}
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-700 hover:bg-slate-100 p-1.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {loading ? (
          <div className="py-10 flex flex-col items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-brand-blue mb-2" />
            <p className="text-sm text-slate-500">{t("transactions.loadingDetails")}</p>
          </div>
        ) : error ? (
          <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-3 text-sm text-red-700">
            {error}
          </p>
        ) : (
          transaction &&
          amountSpec && (
            <div className="space-y-4">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-500">{t("common.amount")}</p>
                  <p
                    className={`mt-0.5 text-xl font-bold tabular-nums whitespace-nowrap ${getAmountTextClass(
                      amountSpec.tone,
                      isVoided
                    )}`}
                  >
                    {formatMoney(amountSpec.signedAmountValue, { signed: !amountSpec.isUnknown })}
                  </p>
                </div>
                <TypeLabel entry={transaction} asBadge />
              </div>

              {cls?.isCashMovement && (
                <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy flex items-start gap-2">
                  <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    {cls.drawerImpact === "in"
                      ? t("entry.drawerHintMovementIn")
                      : t("entry.drawerHintMovementOut")}
                  </span>
                </div>
              )}

              {isCredit && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-950 flex items-start gap-2">
                  <Info className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{t("transactions.linkedCreditNote")}</span>
                </div>
              )}

              <dl className="divide-y divide-slate-100 text-sm">
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500 shrink-0">{t("common.description")}</dt>
                  <dd className="font-medium text-slate-900 text-right break-words min-w-0">
                    {transaction.description}
                  </dd>
                </div>
                {transaction.customer_name && (
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500 shrink-0">{t("common.customer")}</dt>
                    <dd className="font-medium text-brand-navy text-right break-words min-w-0">
                      {transaction.customer_name}
                    </dd>
                  </div>
                )}
                <div className="py-2.5 flex justify-between items-center gap-4">
                  <dt className="text-slate-500">{t("common.category")}</dt>
                  <dd>
                    <CategoryBadge category={transaction.category} />
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between items-center gap-4">
                  <dt className="text-slate-500">{t("common.paymentMethod")}</dt>
                  <dd>
                    <PaymentMethodBadge method={transaction.payment_method} />
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">{t("entry.businessDateLabel")}</dt>
                  <dd className="font-medium text-slate-900">
                    {formatDate(transaction.business_date)}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">{t("common.time")}</dt>
                  <dd className="font-medium text-slate-900">
                    {formatTime(transaction.transaction_time)}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between items-center gap-4">
                  <dt className="text-slate-500">{t("common.status")}</dt>
                  <dd>
                    <StatusBadge status={transaction.status} />
                  </dd>
                </div>
              </dl>

              {locked && !isCredit && (
                <p className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-600">
                  {t("transactions.lockedHint")}
                </p>
              )}

              <div className="pt-2 flex items-center justify-end gap-2.5">
                {isCredit ? (
                  <Link
                    to={transaction.customer_id ? `/credit/${transaction.customer_id}` : "/credit"}
                    onClick={onClose}
                    className="min-h-[42px] rounded-xl bg-brand-blue hover:bg-brand-blueHover text-white px-4 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue inline-flex items-center"
                  >
                    {t("transactions.manageInCredit")}
                  </Link>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() => onDelete(transaction)}
                      className="min-h-[42px] rounded-xl border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-40 disabled:pointer-events-none px-3.5 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 transition-colors inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>{t("common.delete")}</span>
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() => onEdit(transaction)}
                      className="min-h-[42px] rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-40 disabled:pointer-events-none text-white px-4 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors inline-flex items-center gap-1.5"
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                      <span>{t("common.edit")}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}

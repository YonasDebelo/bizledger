import { Banknote, CreditCard, Eye, HandCoins, Pencil, Smartphone, Trash2 } from "lucide-react";
import { useI18n } from "../../context/I18nContext";
import {
  getSignedAmountSpec,
  resolveTransactionClassification,
} from "../../utils/transactionClassification";
import { CategoryBadge, StatusBadge, TypeLabel, useTranslatedPaymentLabel } from "../common/Badge";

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

function PaymentInline({ method }) {
  const getLabel = useTranslatedPaymentLabel();
  const label = getLabel(method);
  const Icon = !method
    ? HandCoins
    : method === "cash"
      ? Banknote
      : method === "card"
        ? CreditCard
        : Smartphone;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap">
      <Icon className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export default function TransactionTable({
  transactions,
  locked = false,
  onView,
  onEdit,
  onDelete,
}) {
  const { t, formatMoney, formatTime } = useI18n();

  return (
    <div className="hidden lg:block rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-xs">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-500">
              <th className="py-3 pl-5 pr-3">{t("transactions.colDescription")}</th>
              <th className="py-3 px-3">{t("transactions.colClassification")}</th>
              <th className="py-3 px-3">{t("transactions.colCategory")}</th>
              <th className="py-3 px-3">{t("transactions.colPayment")}</th>
              <th className="py-3 px-3">{t("transactions.colTime")}</th>
              <th className="py-3 px-3 text-right">{t("transactions.colAmount")}</th>
              <th className="py-3 pl-3 pr-5 text-right">{t("transactions.colActions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {transactions.map((tx) => {
              const cls = resolveTransactionClassification(tx);
              const isVoided = tx.status === "Voided";
              const isCredit = Boolean(cls.isCredit);
              const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
              const amountText = formatMoney(signedAmountValue, { signed: !isUnknown });
              return (
                <tr
                  key={tx.id}
                  className={`transition-colors ${
                    cls.isCashMovement
                      ? "bg-slate-50/45 hover:bg-slate-100/70"
                      : "bg-white hover:bg-slate-50/80"
                  }`}
                >
                  <td className="py-3.5 pl-5 pr-3 font-medium text-slate-900 max-w-[230px] xl:max-w-[320px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onView(tx)}
                        title={tx.description}
                        className={`text-left leading-snug line-clamp-2 break-words hover:text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                          isVoided ? "text-slate-400 line-through" : ""
                        }`}
                      >
                        {tx.description}
                      </button>
                      {isVoided && <StatusBadge status="Voided" />}
                    </div>
                    {tx.customer_name && (
                      <p className="text-xs text-slate-500 mt-0.5">{tx.customer_name}</p>
                    )}
                  </td>
                  <td className="py-3.5 px-3 whitespace-nowrap">
                    <TypeLabel entry={tx} />
                  </td>
                  <td className="py-3.5 px-3 whitespace-nowrap">
                    {cls.isCashMovement ? (
                      <span className="text-xs text-slate-500">{t("transactions.drawerMovementCat")}</span>
                    ) : (
                      <CategoryBadge category={tx.category} />
                    )}
                  </td>
                  <td className="py-3.5 px-3 whitespace-nowrap">
                    <PaymentInline method={tx.payment_method} />
                  </td>
                  <td className="py-3.5 px-3 text-xs xl:text-sm text-slate-600 whitespace-nowrap tabular-nums">
                    {formatTime(tx.transaction_time)}
                  </td>
                  <td
                    className={`py-3.5 px-3 text-right font-semibold whitespace-nowrap tabular-nums ${getAmountTextClass(
                      tone,
                      isVoided
                    )}`}
                  >
                    {amountText}
                  </td>
                  <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={t("transactions.viewDetailsFor", { description: tx.description })}
                        onClick={() => onView(tx)}
                        className="min-h-[36px] min-w-[36px] p-2 rounded-lg text-slate-500 hover:text-brand-blue hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors inline-flex items-center justify-center"
                      >
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      </button>
                      {!isCredit && (
                        <>
                          <button
                            type="button"
                            disabled={locked}
                            aria-label={t("transactions.editLabel", { description: tx.description })}
                            onClick={() => onEdit(tx)}
                            className="min-h-[36px] min-w-[36px] p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors inline-flex items-center justify-center"
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={locked}
                            aria-label={t("transactions.deleteLabel", { description: tx.description })}
                            onClick={() => onDelete(tx)}
                            className="min-h-[36px] min-w-[36px] p-2 rounded-lg text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 transition-colors inline-flex items-center justify-center"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

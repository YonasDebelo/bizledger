import { Link } from "react-router-dom";
import { useI18n } from "../../context/I18nContext";
import { getSignedAmountSpec, resolveTransactionClassification } from "../../utils/transactionClassification";
import {
  CategoryBadge,
  PaymentMethodBadge,
  StatusBadge,
  TypeLabel,
  useTranslatedClassificationLabel,
  useTranslatedPaymentLabel,
} from "../common/Badge";
import { EmptyState } from "../common/StateFeedback";

function getAmountTextClass(tone) {
  if (tone === "income") return "text-emerald-700";
  if (tone === "expense") return "text-red-600";
  if (tone === "movement_in") return "text-brand-navy";
  if (tone === "movement_out") return "text-slate-900";
  if (tone === "credit_sale") return "text-amber-800";
  if (tone === "credit_repayment") return "text-indigo-700";
  return "text-slate-700";
}

export default function RecentTransactionsCard({
  transactions,
  totalCount,
  businessDate,
}) {
  const { t, formatDate, formatMoney, formatTime } = useI18n();
  const getPaymentLabel = useTranslatedPaymentLabel();
  const getClassLabel = useTranslatedClassificationLabel();
  const effectiveTotal = typeof totalCount === "number" ? totalCount : transactions.length;

  return (
    <section className="rounded-2xl bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,29,64,0.04)] overflow-hidden">
      <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold tracking-tight text-brand-navy">
          {t("dashboard.recentTitle")}
        </h2>
        <Link
          to="/transactions"
          className="text-sm font-medium text-brand-blue hover:text-brand-blueHover hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors duration-150"
        >
          {t("dashboard.viewAllTransactions")}
        </Link>
      </div>

      {transactions.length === 0 ? (
        <EmptyState
          embedded
          title={t("dashboard.emptyTitle", { date: formatDate(businessDate) })}
          description={t("dashboard.emptyDesc")}
        />
      ) : (
        <>
          <div className="hidden xl:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-semibold text-slate-500">
                  <th className="py-3 pl-4 pr-2.5 xl:pl-5 xl:pr-4 whitespace-nowrap">{t("common.time")}</th>
                  <th className="py-3 px-2.5 xl:px-4">{t("common.description")}</th>
                  <th className="py-3 px-2.5 xl:px-4 whitespace-nowrap">{t("common.category")}</th>
                  <th className="py-3 px-2.5 xl:px-4 whitespace-nowrap">{t("common.paymentMethod")}</th>
                  <th className="py-3 px-2.5 xl:px-4 whitespace-nowrap">{t("transactions.colClassification")}</th>
                  <th className="py-3 px-2.5 xl:px-4 text-right whitespace-nowrap">{t("common.amount")}</th>
                  <th className="py-3 pl-2.5 pr-4 xl:pl-4 xl:pr-5 text-right whitespace-nowrap">{t("common.status")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs xl:text-sm">
                {transactions.map((tx) => {
                  const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
                  return (
                    <tr key={tx.id} className="hover:bg-slate-50/80 transition-colors duration-150">
                      <td className="py-3 pl-4 pr-2.5 xl:pl-5 xl:pr-4 text-slate-600 whitespace-nowrap">
                        {formatTime(tx.transaction_time)}
                      </td>
                      <td className="py-3 px-2.5 xl:px-4 font-medium text-slate-900">
                        {tx.description}
                        {tx.customer_name && (
                          <span className="ml-1.5 text-xs text-slate-500">({tx.customer_name})</span>
                        )}
                      </td>
                      <td className="py-3 px-2.5 xl:px-4 whitespace-nowrap">
                        <CategoryBadge category={tx.category} />
                      </td>
                      <td className="py-3 px-2.5 xl:px-4 whitespace-nowrap">
                        <PaymentMethodBadge method={tx.payment_method} />
                      </td>
                      <td className="py-3 px-2.5 xl:px-4 whitespace-nowrap">
                        <TypeLabel entry={tx} />
                      </td>
                      <td
                        className={`py-3 px-2.5 xl:px-4 text-right font-semibold tabular-nums whitespace-nowrap ${getAmountTextClass(
                          tone
                        )}`}
                      >
                        {formatMoney(signedAmountValue, { signed: !isUnknown })}
                      </td>
                      <td className="py-3 pl-2.5 pr-4 xl:pl-4 xl:pr-5 text-right whitespace-nowrap">
                        <StatusBadge status={tx.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="xl:hidden divide-y divide-slate-100">
            {transactions.map((tx) => {
              const cls = resolveTransactionClassification(tx);
              const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
              const signedAmount = formatMoney(signedAmountValue, { signed: !isUnknown });
              const methodLabel = getPaymentLabel(tx.payment_method);

              return (
                <div key={tx.id} className="px-4 py-3 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-slate-900 break-words">
                      {tx.description}
                      {tx.customer_name && (
                        <span className="ml-1 text-xs text-slate-500">({tx.customer_name})</span>
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {formatTime(tx.transaction_time)} · {getClassLabel(cls)} · {methodLabel}
                    </p>
                  </div>
                  <span
                    className={`text-sm font-bold tabular-nums whitespace-nowrap shrink-0 ${getAmountTextClass(
                      tone
                    )}`}
                  >
                    {signedAmount}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="px-4 sm:px-6 py-3 border-t border-slate-100 text-xs text-slate-500">
            {t("dashboard.showingEntries", { shown: transactions.length, total: effectiveTotal })}
          </div>
        </>
      )}
    </section>
  );
}

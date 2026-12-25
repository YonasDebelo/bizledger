import { Link } from "react-router-dom";
import { formatBusinessDate, formatCurrency, formatTime12h } from "../../utils/formatters";
import { getSignedAmountSpec, resolveTransactionClassification } from "../../utils/transactionClassification";
import {
  CategoryBadge,
  PAYMENT_METHOD_LABELS,
  PaymentMethodBadge,
  StatusBadge,
  TypeLabel,
} from "../common/Badge";
import { EmptyState } from "../common/StateFeedback";

function getAmountTextClass(tone) {
  if (tone === "income") return "text-emerald-700";
  if (tone === "expense") return "text-red-600";
  if (tone === "movement_in") return "text-brand-navy";
  if (tone === "movement_out") return "text-slate-900";
  return "text-slate-700";
}

export default function RecentTransactionsCard({
  transactions,
  totalCount,
  businessDate,
}) {
  return (
    <section className="rounded-2xl bg-white border border-slate-200 shadow-xs overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-900">Recent ledger entries</h2>
        <Link
          to="/transactions"
          className="text-sm font-medium text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
        >
          View all transactions
        </Link>
      </div>

      {transactions.length === 0 ? (
        <div className="p-4">
          <EmptyState
            title={`No transactions on ${formatBusinessDate(businessDate)}`}
            description="Record sales, expenses, or drawer cash movements in the Transactions ledger to see your daily summary."
          />
        </div>
      ) : (
        <>
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-semibold text-slate-500">
                  <th className="py-3 px-5">Time</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Payment method</th>
                  <th className="py-3 px-4">Classification</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {transactions.map((tx) => {
                  const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
                  return (
                    <tr key={tx.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-3 px-5 text-slate-600 whitespace-nowrap">
                        {formatTime12h(tx.transaction_time)}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900">{tx.description}</td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <CategoryBadge category={tx.category} />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <PaymentMethodBadge method={tx.payment_method} />
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <TypeLabel entry={tx} />
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-semibold whitespace-nowrap ${getAmountTextClass(
                          tone
                        )}`}
                      >
                        {formatCurrency(signedAmountValue, { signed: !isUnknown })}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <StatusBadge status={tx.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="md:hidden divide-y divide-slate-100">
            {transactions.map((tx) => {
              const cls = resolveTransactionClassification(tx);
              const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
              const signedAmount = formatCurrency(signedAmountValue, { signed: !isUnknown });
              const methodLabel = PAYMENT_METHOD_LABELS[tx.payment_method] || tx.payment_method;

              return (
                <div key={tx.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{tx.description}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {formatTime12h(tx.transaction_time)} · {cls.shortLabel} · {methodLabel}
                    </p>
                  </div>
                  <span className={`text-sm font-bold whitespace-nowrap ${getAmountTextClass(tone)}`}>
                    {signedAmount}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="px-5 py-3 border-t border-slate-100 text-xs text-slate-500">
            Showing {transactions.length} of {totalCount}{" "}
            {totalCount === 1 ? "completed ledger entry" : "completed ledger entries"}
          </div>
        </>
      )}
    </section>
  );
}

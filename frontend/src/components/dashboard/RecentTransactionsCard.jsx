import { Link } from "react-router-dom";
import { formatBusinessDate, formatCurrency, formatTime12h } from "../../utils/formatters";
import { CategoryBadge, PaymentMethodBadge, StatusBadge, TypeLabel } from "../common/Badge";
import { EmptyState } from "../common/StateFeedback";
import { PAYMENT_METHOD_LABELS } from "../common/Badge";

export default function RecentTransactionsCard({
  transactions,
  totalCount,
  businessDate,
}) {
  return (
    <section className="rounded-2xl bg-white border border-slate-200 shadow-xs overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-900">Recent transactions</h2>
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
            description="Record income or expenses in the Transactions ledger to see your daily summary."
          />
        </div>
      ) : (
        <>
          {/* Desktop table matching Page 1 */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-semibold text-slate-500">
                  <th className="py-3 px-5">Time</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Payment method</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {transactions.map((tx) => (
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
                      <TypeLabel type={tx.type} />
                    </td>
                    <td className="py-3 px-4 text-right font-semibold text-slate-900 whitespace-nowrap">
                      {formatCurrency(tx.amount)}
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <StatusBadge status={tx.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile compact list matching Page 11 */}
          <div className="md:hidden divide-y divide-slate-100">
            {transactions.map((tx) => {
              const isIncome = tx.type === "income";
              const signedAmount = formatCurrency(
                isIncome ? tx.amount : `-${tx.amount}`,
                { signed: true }
              );
              const methodLabel = PAYMENT_METHOD_LABELS[tx.payment_method] || tx.payment_method;

              return (
                <div key={tx.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{tx.description}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {formatTime12h(tx.transaction_time)} · {methodLabel} · {tx.status}
                    </p>
                  </div>
                  <span
                    className={`text-sm font-bold whitespace-nowrap ${
                      isIncome ? "text-emerald-600" : "text-red-600"
                    }`}
                  >
                    {signedAmount}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="px-5 py-3 border-t border-slate-100 text-xs text-slate-500">
            Showing {transactions.length} of {totalCount}{" "}
            {totalCount === 1 ? "transaction" : "transactions"}
          </div>
        </>
      )}
    </section>
  );
}

import { Eye, Pencil, Trash2 } from "lucide-react";
import { formatCurrency, formatTime12h } from "../../utils/formatters";
import { getSignedAmountSpec } from "../../utils/transactionClassification";
import { CategoryBadge, PaymentMethodBadge, TypeLabel } from "../common/Badge";

function getAmountTextClass(tone) {
  if (tone === "income") return "text-emerald-700";
  if (tone === "expense") return "text-red-600";
  if (tone === "movement_in") return "text-brand-navy";
  if (tone === "movement_out") return "text-slate-900";
  return "text-slate-700";
}

export default function TransactionTable({
  transactions,
  locked = false,
  onView,
  onEdit,
  onDelete,
}) {
  return (
    <div className="hidden md:block rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-xs">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
              <th className="py-3.5 px-5">Time</th>
              <th className="py-3.5 px-4">Description</th>
              <th className="py-3.5 px-4">Category</th>
              <th className="py-3.5 px-4">Payment method</th>
              <th className="py-3.5 px-4">Classification</th>
              <th className="py-3.5 px-4 text-right">Amount</th>
              <th className="py-3.5 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {transactions.map((tx) => {
              const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
              const amountText = formatCurrency(signedAmountValue, { signed: !isUnknown });
              return (
                <tr key={tx.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-3.5 px-5 text-slate-600 whitespace-nowrap">
                    {formatTime12h(tx.transaction_time)}
                  </td>
                  <td className="py-3.5 px-4 font-medium text-slate-900">
                    <button
                      type="button"
                      onClick={() => onView(tx)}
                      className="text-left hover:text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                    >
                      {tx.description}
                    </button>
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    <CategoryBadge category={tx.category} />
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    <PaymentMethodBadge method={tx.payment_method} />
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    <TypeLabel entry={tx} />
                  </td>
                  <td
                    className={`py-3.5 px-4 text-right font-semibold whitespace-nowrap ${getAmountTextClass(
                      tone
                    )}`}
                  >
                    {amountText}
                  </td>
                  <td className="py-3.5 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`View ${tx.description}`}
                        onClick={() => onView(tx)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-brand-blue hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                      >
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={locked}
                        aria-label={`Edit ${tx.description}`}
                        onClick={() => onEdit(tx)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={locked}
                        aria-label={`Delete ${tx.description}`}
                        onClick={() => onDelete(tx)}
                        className="p-1.5 rounded-lg text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 transition-colors"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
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

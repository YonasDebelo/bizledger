import { Eye, Pencil, Trash2 } from "lucide-react";
import { formatCurrency, formatTime12h } from "../../utils/formatters";
import { PaymentMethodBadge } from "../common/Badge";

export default function TransactionCardList({
  transactions,
  locked = false,
  onView,
  onEdit,
  onDelete,
}) {
  return (
    <div className="md:hidden space-y-3">
      {transactions.map((tx) => {
        const isIncome = tx.type === "income";
        const signedAmount = formatCurrency(
          isIncome ? tx.amount : `-${tx.amount}`,
          { signed: true }
        );

        return (
          <div
            key={tx.id}
            className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs space-y-2.5"
          >
            <div className="flex items-start justify-between gap-3">
              <button
                type="button"
                onClick={() => onView(tx)}
                className="text-left text-sm font-semibold text-slate-900 hover:text-brand-blue rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
              >
                {tx.description}
              </button>
              <span
                className={`text-sm font-bold whitespace-nowrap ${
                  isIncome ? "text-emerald-700" : "text-red-600"
                }`}
              >
                {signedAmount}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span>{formatTime12h(tx.transaction_time)}</span>
                <PaymentMethodBadge method={tx.payment_method} />
              </div>

              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  aria-label={`View ${tx.description}`}
                  onClick={() => onView(tx)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-brand-blue hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                >
                  <Eye className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={locked}
                  aria-label={`Edit ${tx.description}`}
                  onClick={() => onEdit(tx)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={locked}
                  aria-label={`Delete ${tx.description}`}
                  onClick={() => onDelete(tx)}
                  className="p-1.5 rounded-lg text-red-600 hover:text-red-700 hover:bg-red-50 disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

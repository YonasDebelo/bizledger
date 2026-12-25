import { Eye, Pencil, Trash2 } from "lucide-react";
import { formatCurrency, formatTime12h } from "../../utils/formatters";
import { getSignedAmountSpec } from "../../utils/transactionClassification";
import { PaymentMethodBadge, TypeLabel } from "../common/Badge";

function getAmountTextClass(tone) {
  if (tone === "income") return "text-emerald-700";
  if (tone === "expense") return "text-red-600";
  if (tone === "movement_in") return "text-brand-navy";
  if (tone === "movement_out") return "text-slate-900";
  return "text-slate-700";
}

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
        const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
        const signedAmount = formatCurrency(signedAmountValue, { signed: !isUnknown });

        return (
          <div
            key={tx.id}
            className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs space-y-2.5 overflow-hidden"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0 space-y-1">
                <button
                  type="button"
                  onClick={() => onView(tx)}
                  className="w-full max-w-full text-left text-sm font-semibold text-slate-900 hover:text-brand-blue rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue block break-words"
                >
                  {tx.description}
                </button>
                <TypeLabel entry={tx} asBadge />
              </div>
              <span className={`text-sm font-bold whitespace-nowrap shrink-0 tabular-nums ${getAmountTextClass(tone)}`}>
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

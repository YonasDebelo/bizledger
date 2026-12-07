import { Check, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { formatBusinessDate, formatCurrency } from "../../utils/formatters";

function DifferenceBadge({ status }) {
  if (status === "shortfall") {
    return (
      <span className="inline-flex items-center rounded-md bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-600">
        Shortfall
      </span>
    );
  }
  if (status === "overage") {
    return (
      <span className="inline-flex items-center rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
        Overage
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
      Balanced
    </span>
  );
}

export default function ClosingSummaryModal({ open, closing, onClose, onRequestReopen }) {
  const { user } = useAuth();
  const navigate = useNavigate();

  if (!open || !closing) return null;

  const isShortfall = closing.difference_status === "shortfall";
  const isOverage = closing.difference_status === "overage";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="closing-summary-title"
    >
      <div className="w-full max-w-[460px] rounded-2xl bg-white border border-slate-200 shadow-xl p-6 my-auto space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Check className="h-5 w-5" />
            </div>
            <div>
              <h2 id="closing-summary-title" className="text-lg font-bold text-slate-900">
                Business day closed
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {formatBusinessDate(closing.business_date)}
                {user?.store_name ? ` · ${user.store_name}` : ""}
                {user?.full_name ? ` · ${user.full_name}` : ""}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close summary"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <dl className="space-y-2.5 text-sm">
          <div className="flex items-center justify-between">
            <dt className="text-slate-600">Opening cash</dt>
            <dd className="font-medium text-slate-900">{formatCurrency(closing.opening_cash)}</dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-slate-600">Cash income</dt>
            <dd className="font-medium text-emerald-600">
              + {formatCurrency(closing.cash_income)}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-slate-600">Cash expenses</dt>
            <dd className="font-medium text-red-600">
              − {formatCurrency(closing.cash_expenses)}
            </dd>
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
            <dt className="font-semibold text-slate-900">Expected cash</dt>
            <dd className="font-bold text-slate-900">{formatCurrency(closing.expected_cash)}</dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="font-semibold text-slate-900">Counted cash</dt>
            <dd className="font-bold text-slate-900">{formatCurrency(closing.counted_cash)}</dd>
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
            <dt className="font-semibold text-slate-900">Difference</dt>
            <dd className="flex items-center gap-2">
              <DifferenceBadge status={closing.difference_status} />
              <span
                className={`text-base font-bold ${
                  isShortfall
                    ? "text-red-600"
                    : isOverage
                      ? "text-emerald-600"
                      : "text-slate-900"
                }`}
              >
                {formatCurrency(closing.difference)}
              </span>
            </dd>
          </div>
        </dl>

        <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy space-y-1">
          <p className="font-medium">
            Digital payments (not in drawer): {formatCurrency(closing.digital_income)} received,{" "}
            {formatCurrency(closing.digital_expenses)} paid.
          </p>
          <p className="text-slate-600">
            Card: {formatCurrency(closing.card_income)} in / {formatCurrency(closing.card_expenses)}{" "}
            out · Mobile Money: {formatCurrency(closing.mobile_money_income)} in /{" "}
            {formatCurrency(closing.mobile_money_expenses)} out
          </p>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onRequestReopen}
            className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Reopen day
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              navigate("/");
            }}
            className="rounded-xl bg-brand-blue hover:bg-brand-blueHover px-5 py-2.5 text-sm font-semibold text-white transition-colors"
          >
            Back to dashboard
          </button>
        </div>
      </div>
    </div>
  );
}

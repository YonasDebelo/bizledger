import { AlertTriangle, ArrowRight, CheckCircle2, Info } from "lucide-react";
import { Link } from "react-router-dom";
import {
  getOpeningBalanceProvenanceLabel,
  getOpeningCashMismatchAdvisory,
} from "../../utils/closingDisplay";
import { formatBusinessDate, formatCurrency } from "../../utils/formatters";

function StatusBadge({ closing }) {
  if (closing.status === "closed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span>Closed</span>
      </span>
    );
  }
  if (closing.opening_cash === null || closing.difference_status === "shortfall") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700">
        <AlertTriangle className="h-3.5 w-3.5" />
        <span>Attention</span>
      </span>
    );
  }
  if (closing.difference_status === "overage") {
    return (
      <span className="inline-flex items-center rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
        Overage
      </span>
    );
  }
  if (closing.difference_status === "balanced") {
    return (
      <span className="inline-flex items-center rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
        Balanced
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
      Open
    </span>
  );
}

export default function ReconciliationBanner({ closing }) {
  if (!closing) return null;

  const isClosed = closing.status === "closed";
  const hasOpening = closing.opening_cash !== null;
  const hasCounted = closing.counted_cash !== null;
  const isShortfall = closing.difference_status === "shortfall";
  const isOverage = closing.difference_status === "overage";
  const provenanceLabel = getOpeningBalanceProvenanceLabel(closing);
  const mismatchAdvisory = getOpeningCashMismatchAdvisory(closing);

  return (
    <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 shadow-xs space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-bold text-slate-900">Daily cash reconciliation</h2>
          <StatusBadge closing={closing} />
        </div>
        {provenanceLabel && <span className="text-xs text-slate-600">{provenanceLabel}</span>}
      </div>

      {/* Desktop horizontal formula matching Page 1 */}
      <div className="hidden lg:grid grid-cols-12 items-start gap-2 pt-1">
        <div className="col-span-2">
          <p className="text-xs text-slate-500">Opening cash</p>
          <p className="mt-1 text-base font-bold text-slate-900">
            {hasOpening ? formatCurrency(closing.opening_cash) : "Not set"}
          </p>
        </div>
        <div className="col-span-2 flex items-start gap-2">
          <span className="text-slate-400 font-semibold mt-5">+</span>
          <div>
            <p className="text-xs text-slate-500">Cash income</p>
            <p className="mt-1 text-base font-bold text-emerald-700">
              {formatCurrency(closing.cash_income)}
            </p>
            <p className="text-[11px] text-emerald-700">(Cash only)</p>
          </div>
        </div>
        <div className="col-span-2 flex items-start gap-2">
          <span className="text-slate-400 font-semibold mt-5">−</span>
          <div>
            <p className="text-xs text-slate-500">Cash expenses</p>
            <p className="mt-1 text-base font-bold text-red-600">
              {formatCurrency(closing.cash_expenses)}
            </p>
            <p className="text-[11px] text-red-600">(Cash only)</p>
          </div>
        </div>
        <div className="col-span-2 flex items-start gap-2 pr-2 border-r border-slate-200">
          <span className="text-slate-400 font-semibold mt-5">=</span>
          <div>
            <p className="text-xs text-slate-500">Expected cash</p>
            <p className="mt-1 text-base font-bold text-slate-900">
              {hasOpening ? formatCurrency(closing.expected_cash) : "—"}
            </p>
          </div>
        </div>
        <div className="col-span-2 pl-2">
          <p className="text-xs text-slate-500">Counted cash</p>
          <p className="mt-1 text-base font-bold text-slate-900">
            {hasCounted ? formatCurrency(closing.counted_cash) : "Not counted"}
          </p>
          {!isClosed && (
            <Link
              to="/closing"
              className="text-xs font-medium text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              {hasCounted ? "Edit count" : "Enter count"}
            </Link>
          )}
        </div>
        <div className="col-span-2 flex items-start gap-2">
          <span className="text-slate-400 font-semibold mt-5">=</span>
          <div>
            <p className="text-xs text-slate-500">Difference</p>
            <p
              className={`mt-1 text-base font-bold ${
                isShortfall
                  ? "text-red-600"
                  : isOverage
                    ? "text-emerald-700"
                    : "text-slate-900"
              }`}
            >
              {closing.difference !== null ? formatCurrency(closing.difference) : "—"}
            </p>
            {closing.difference_status && (
              <span
                className={`inline-block mt-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                  isShortfall
                    ? "bg-red-50 text-red-700"
                    : "bg-emerald-50 text-emerald-700"
                }`}
              >
                {closing.difference_status === "shortfall"
                  ? "Shortfall"
                  : closing.difference_status === "overage"
                    ? "Overage"
                    : "Balanced"}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Mobile / Tablet stacked key-value card matching Page 11 */}
      <div className="lg:hidden rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-2.5 text-sm">
        <div className="flex justify-between">
          <span className="text-slate-600">Opening cash</span>
          <span className="font-semibold text-slate-900">
            {hasOpening ? formatCurrency(closing.opening_cash) : "Not set"}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-600">Cash income (Cash only)</span>
          <span className="font-semibold text-emerald-600">{formatCurrency(closing.cash_income)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-600">Cash expenses (Cash only)</span>
          <span className="font-semibold text-red-600">{formatCurrency(closing.cash_expenses)}</span>
        </div>
        <div className="flex justify-between pt-2 border-t border-slate-200">
          <span className="font-semibold text-slate-900">Expected cash</span>
          <span className="font-bold text-slate-900">
            {hasOpening ? formatCurrency(closing.expected_cash) : "—"}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-600">Counted cash</span>
          <span className="font-semibold text-slate-900">
            {hasCounted ? formatCurrency(closing.counted_cash) : "Not counted"}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-600">Difference</span>
          <span
            className={`font-bold ${
              isShortfall ? "text-red-600" : isOverage ? "text-emerald-600" : "text-slate-900"
            }`}
          >
            {closing.difference !== null ? formatCurrency(closing.difference) : "—"}
          </span>
        </div>
      </div>

      {/* Non-blocking Historical Opening-Balance Advisory */}
      {mismatchAdvisory && (
        <div
          role="note"
          className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2"
        >
          <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">{mismatchAdvisory.title}</p>
            <p className="mt-0.5">{mismatchAdvisory.message}</p>
          </div>
        </div>
      )}

      {/* Contextual Notice + Action Buttons */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex-1">
          {isClosed ? (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {formatBusinessDate(closing.business_date)} is closed. Transactions are locked.
              </span>
            </div>
          ) : closing.opening_cash_status === "previous_day_open" ? (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Previous business day ({formatBusinessDate(closing.previous_open_date)}) is still
                open. Close it first or enter opening cash manually.
              </span>
            </div>
          ) : !hasOpening ? (
            <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy flex items-start gap-2">
              <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
              <span>Enter opening cash in Daily closing to calculate expected physical cash.</span>
            </div>
          ) : isShortfall ? (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
              <Info className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                There is a cash shortfall. Please review your cash transactions and try recounting.
              </span>
            </div>
          ) : (
            <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy flex items-start gap-2">
              <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
              <span>Count physical cash in your drawer and confirm daily closing when ready.</span>
            </div>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
          <Link
            to="/closing"
            className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-700 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
          >
            View closing details
          </Link>
          <Link
            to="/closing"
            className="rounded-xl bg-brand-blue hover:bg-brand-blueHover px-4 py-2.5 text-sm font-semibold text-white inline-flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors"
          >
            <span>{isClosed ? "View summary" : "Close business day"}</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </section>
  );
}

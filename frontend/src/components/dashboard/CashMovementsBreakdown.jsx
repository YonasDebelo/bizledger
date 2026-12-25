import { ArrowDownLeft, ArrowUpRight, Building2, ChevronDown, ChevronUp, UserMinus, UserPlus } from "lucide-react";
import { useState } from "react";
import { formatCurrency } from "../../utils/formatters";

function hasAnyMovement(summary) {
  if (!summary) return false;
  return ["bank_deposits", "bank_withdrawals", "owner_withdrawals", "owner_contributions"].some(
    (key) => summary[key] !== undefined && summary[key] !== null && summary[key] !== "0.00"
  );
}

export default function CashMovementsBreakdown({ summary }) {
  const [expanded, setExpanded] = useState(true);
  if (!hasAnyMovement(summary)) {
    return null;
  }

  const netMoves = summary.net_cash_movements ?? "0.00";
  const netDrawer = summary.net_drawer_movement ?? "0.00";
  const isNegNetMoves = String(netMoves).startsWith("-");
  const isNegDrawer = String(netDrawer).startsWith("-");

  const items = [
    {
      label: "Bank withdrawals",
      sublabel: "Into drawer",
      amount: summary.bank_withdrawals ?? "0.00",
      signed: false,
      prefix: "+",
      icon: Building2,
      dirIcon: ArrowDownLeft,
      tone: "text-sky-700",
      bg: "bg-sky-50 text-sky-700",
    },
    {
      label: "Owner contributions",
      sublabel: "Into drawer",
      amount: summary.owner_contributions ?? "0.00",
      prefix: "+",
      icon: UserPlus,
      dirIcon: ArrowDownLeft,
      tone: "text-indigo-700",
      bg: "bg-indigo-50 text-indigo-700",
    },
    {
      label: "Bank deposits",
      sublabel: "Out of drawer",
      amount: summary.bank_deposits ?? "0.00",
      prefix: "−",
      icon: Building2,
      dirIcon: ArrowUpRight,
      tone: "text-slate-700",
      bg: "bg-slate-100 text-slate-700",
    },
    {
      label: "Personal withdrawals",
      sublabel: "Out of drawer",
      amount: summary.owner_withdrawals ?? "0.00",
      prefix: "−",
      icon: UserMinus,
      dirIcon: ArrowUpRight,
      tone: "text-amber-800",
      bg: "bg-amber-50 text-amber-800",
    },
  ];

  return (
    <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Physical cash movements</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Drawer cash transfers and owner funds — excluded from operating income and expenses
          </p>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
        >
          <span>Net movements: {formatCurrency(netMoves, { signed: true })}</span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {expanded && (
        <div className="biz-panel-reveal space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {items.map(({ label, sublabel, amount, prefix, icon: Icon, dirIcon: DirIcon, tone, bg }) => (
              <div
                key={label}
                className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 flex flex-col justify-between gap-2.5"
              >
                <div className="flex items-center gap-2.5">
                  <div className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${bg}`}>
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-800 leading-snug">{label}</p>
                    <p className="text-[11px] text-slate-500 flex items-center gap-0.5">
                      <DirIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{sublabel}</span>
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end border-t border-slate-200/70 pt-2">
                  <span className={`text-sm font-bold whitespace-nowrap tabular-nums ${tone}`}>
                    {amount === "0.00" ? formatCurrency("0.00") : `${prefix} ${formatCurrency(amount)}`}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="text-slate-600">
              <span className="font-semibold text-slate-800">Net cash movements:</span>{" "}
              <span className={isNegNetMoves ? "text-amber-800 font-semibold" : "text-brand-navy font-semibold"}>
                {formatCurrency(netMoves, { signed: true })}
              </span>
            </div>
            <div className="text-slate-600">
              <span className="font-semibold text-slate-800">Net drawer movement (Cash ops + Movements):</span>{" "}
              <span className={isNegDrawer ? "text-red-600 font-semibold" : "text-emerald-700 font-semibold"}>
                {formatCurrency(netDrawer, { signed: true })}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

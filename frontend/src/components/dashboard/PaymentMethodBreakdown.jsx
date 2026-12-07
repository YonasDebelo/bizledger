import { Banknote, CreditCard, Info, Smartphone } from "lucide-react";
import { formatCurrency } from "../../utils/formatters";

const METHODS = [
  {
    key: "cash",
    label: "Cash",
    subtitle: "Physical drawer cash flow",
    icon: Banknote,
    iconStyle: "bg-emerald-50 text-emerald-700",
    incomeKey: "cash_income",
    expenseKey: "cash_expenses",
  },
  {
    key: "card",
    label: "Card",
    subtitle: "POS & card settlements",
    icon: CreditCard,
    iconStyle: "bg-blue-50 text-blue-700",
    incomeKey: "card_income",
    expenseKey: "card_expenses",
  },
  {
    key: "mobile_money",
    label: "Mobile Money",
    subtitle: "Digital wallet transfers",
    icon: Smartphone,
    iconStyle: "bg-purple-50 text-purple-700",
    incomeKey: "mobile_money_income",
    expenseKey: "mobile_money_expenses",
  },
];

export default function PaymentMethodBreakdown({ summary }) {
  return (
    <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900">Payment method summary</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Authoritative income and expense totals by payment channel
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {METHODS.map(({ key, label, subtitle, icon: Icon, iconStyle, incomeKey, expenseKey }) => (
          <div
            key={key}
            className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3"
          >
            <div className="flex items-center gap-2.5">
              <div className={`h-8 w-8 rounded-lg flex items-center justify-center ${iconStyle}`}>
                <Icon className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">{label}</p>
                <p className="text-xs text-slate-500">{subtitle}</p>
              </div>
            </div>

            <div className="space-y-1.5 pt-1 border-t border-slate-200/80 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Income</span>
                <span className="font-semibold text-emerald-600">
                  {formatCurrency(summary[incomeKey])}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Expenses</span>
                <span className="font-semibold text-red-600">
                  {formatCurrency(summary[expenseKey])}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl bg-blue-50 border border-blue-100 px-4 py-2.5 flex items-start gap-2.5 text-xs text-brand-navy">
        <Info className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" />
        <span>
          Opening cash balances and physical cash reconciliation will be connected in Phase 5.
        </span>
      </div>
    </section>
  );
}

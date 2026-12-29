import { Banknote, CreditCard, Smartphone } from "lucide-react";
import { useI18n } from "../../context/I18nContext";

export default function PaymentMethodBreakdown({ summary }) {
  const { t, formatMoney } = useI18n();

  const methods = [
    {
      key: "cash",
      label: t("dashboard.cashChannel"),
      subtitle: t("dashboard.cashChannelSub"),
      icon: Banknote,
      iconStyle: "bg-emerald-50 text-emerald-700",
      incomeKey: "cash_income",
      expenseKey: "cash_expenses",
    },
    {
      key: "card",
      label: t("dashboard.cardChannel"),
      subtitle: t("dashboard.cardChannelSub"),
      icon: CreditCard,
      iconStyle: "bg-blue-50 text-blue-700",
      incomeKey: "card_income",
      expenseKey: "card_expenses",
    },
    {
      key: "mobile_money",
      label: t("dashboard.mobileMoneyChannel"),
      subtitle: t("dashboard.mobileMoneyChannelSub"),
      icon: Smartphone,
      iconStyle: "bg-purple-50 text-purple-700",
      incomeKey: "mobile_money_income",
      expenseKey: "mobile_money_expenses",
    },
  ];

  return (
    <section
      aria-labelledby="payment-channels-heading"
      className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-6 shadow-[0_1px_2px_rgba(15,29,64,0.04)] space-y-4"
    >
      <div>
        <h2 id="payment-channels-heading" className="text-base font-semibold tracking-tight text-brand-navy">
          {t("dashboard.paymentSummaryTitle")}
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          {t("dashboard.paymentSummarySubtitle")}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5 sm:gap-4">
        {methods.map(({ key, label, subtitle, icon: Icon, iconStyle, incomeKey, expenseKey }) => (
          <div key={key} className="rounded-xl bg-slate-50/80 p-4 space-y-3 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${iconStyle}`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">{label}</p>
                <p className="text-xs text-slate-600">{subtitle}</p>
              </div>
            </div>

            <div className="space-y-1.5 pt-2.5 border-t border-slate-200/70 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="text-slate-600">{t("dashboard.income")}</span>
                <span className="font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                  {formatMoney(summary[incomeKey])}
                </span>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="text-slate-600">{t("dashboard.expenses")}</span>
                <span className="font-semibold text-red-600 tabular-nums whitespace-nowrap">
                  {formatMoney(summary[expenseKey])}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

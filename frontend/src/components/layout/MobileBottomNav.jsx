import { BarChart3, CalendarCheck, HandCoins, Home, List } from "lucide-react";
import { NavLink } from "react-router-dom";
import { useI18n } from "../../context/I18nContext";

const NAV_ITEMS = [
  { to: "/", labelKey: "nav.dashboard", shortKey: "nav.dashboardShort", icon: Home, end: true },
  { to: "/transactions", labelKey: "nav.transactions", shortKey: "nav.transactionsShort", icon: List, end: false },
  { to: "/credit", labelKey: "nav.credit", shortKey: "nav.creditShort", icon: HandCoins, end: false },
  { to: "/analytics", labelKey: "nav.analytics", shortKey: "nav.analyticsShort", icon: BarChart3, end: false },
  { to: "/closing", labelKey: "nav.closing", shortKey: "nav.closingShort", icon: CalendarCheck, end: false },
];

export default function MobileBottomNav() {
  const { t } = useI18n();

  return (
    <nav
      aria-label={t("nav.mobileNavigation")}
      className="no-print lg:hidden fixed bottom-0 inset-x-0 z-30 bg-brand-navy border-t border-white/10 px-1 sm:px-4 py-1.5 grid grid-cols-5 gap-0.5 sm:gap-2"
    >
      {NAV_ITEMS.map(({ to, labelKey, shortKey, icon: Icon, end }) => {
        const fullLabel = t(labelKey);
        return (
          <NavLink
            key={to}
            to={to}
            end={end}
            aria-label={fullLabel}
            className={({ isActive }) =>
              `min-h-[46px] flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 py-1 sm:py-2 px-1 sm:px-2 rounded-xl text-[10px] sm:text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors duration-150 min-w-0 ${
                isActive
                  ? "bg-brand-blue text-white"
                  : "text-slate-200 hover:bg-white/10 hover:text-white"
              }`
            }
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="sm:hidden truncate max-w-full leading-tight">{t(shortKey)}</span>
            <span className="hidden sm:inline truncate">{fullLabel}</span>
          </NavLink>
        );
      })}
    </nav>
  );
}

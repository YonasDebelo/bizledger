import { BarChart3, CalendarCheck, HandCoins, Home, List, LogOut } from "lucide-react";
import { NavLink } from "react-router-dom";
import { useI18n } from "../../context/I18nContext";

const NAV_ITEMS = [
  { to: "/", labelKey: "nav.dashboard", icon: Home, end: true },
  { to: "/transactions", labelKey: "nav.transactions", icon: List, end: false },
  { to: "/credit", labelKey: "nav.credit", icon: HandCoins, end: false },
  { to: "/analytics", labelKey: "nav.analytics", icon: BarChart3, end: false },
  { to: "/closing", labelKey: "nav.closing", icon: CalendarCheck, end: false },
];

export default function Sidebar({ onLogout }) {
  const { t } = useI18n();

  return (
    <aside className="no-print hidden lg:flex lg:w-56 xl:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-brand-navy text-white z-20">
      <div className="px-6 py-6">
        <span className="text-xl font-bold tracking-tight text-white">{t("common.appName")}</span>
      </div>

      <nav aria-label={t("nav.mainNavigation")} className="flex-1 px-3 space-y-1.5">
        {NAV_ITEMS.map(({ to, labelKey, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors duration-150 ${
                isActive
                  ? "bg-brand-blue text-white shadow-sm"
                  : "text-slate-200 hover:bg-white/10 hover:text-white"
              }`
            }
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="leading-snug">{t(labelKey)}</span>
          </NavLink>
        ))}
      </nav>

      <div className="p-3 border-t border-white/10">
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium text-slate-200 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors duration-150"
        >
          <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("nav.logout")}</span>
        </button>
      </div>
    </aside>
  );
}

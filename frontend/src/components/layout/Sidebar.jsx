import { CalendarCheck, Home, List, LogOut } from "lucide-react";
import { NavLink } from "react-router-dom";

const NAV_ITEMS = [
  { to: "/", label: "Dashboard", icon: Home, end: true },
  { to: "/transactions", label: "Transactions", icon: List, end: false },
  { to: "/closing", label: "Daily closing", icon: CalendarCheck, end: false },
];

export default function Sidebar({ onLogout }) {
  return (
    <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-brand-navy text-white z-20">
      <div className="px-6 py-6">
        <span className="text-xl font-bold tracking-tight text-white">BizLedger</span>
      </div>

      <nav aria-label="Main navigation" className="flex-1 px-3 space-y-1.5">
        {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors ${
                isActive
                  ? "bg-brand-blue text-white shadow-sm"
                  : "text-slate-200 hover:bg-white/10 hover:text-white"
              }`
            }
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      <div className="p-3 border-t border-white/10">
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium text-slate-200 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors"
        >
          <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Log out</span>
        </button>
      </div>
    </aside>
  );
}

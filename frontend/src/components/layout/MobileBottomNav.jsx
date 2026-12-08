import { CalendarCheck, Home, List } from "lucide-react";
import { NavLink } from "react-router-dom";

const NAV_ITEMS = [
  { to: "/", label: "Dashboard", icon: Home, end: true },
  { to: "/transactions", label: "Transactions", icon: List, end: false },
  { to: "/closing", label: "Daily closing", icon: CalendarCheck, end: false },
];

export default function MobileBottomNav() {
  return (
    <nav
      aria-label="Mobile navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-brand-navy border-t border-white/10 px-2 py-1.5 grid grid-cols-3 gap-1"
    >
      {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            `flex flex-col items-center justify-center gap-1 py-1.5 px-2 rounded-xl text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors ${
              isActive
                ? "bg-brand-blue text-white"
                : "text-slate-200 hover:text-white"
            }`
          }
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

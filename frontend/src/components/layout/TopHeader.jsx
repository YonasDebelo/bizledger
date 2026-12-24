import { useRef } from "react";
import { Calendar, ChevronDown, LogOut } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useBusinessDate } from "../../context/DateContext";
import { formatBusinessDate } from "../../utils/formatters";

function getInitials(fullName) {
  if (!fullName) return "U";
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function TopHeader({ title, datePickerDisabled = false, onLogout }) {
  const { user } = useAuth();
  const { businessDate, setBusinessDate } = useBusinessDate();
  const dateInputRef = useRef(null);
  const initials = getInitials(user?.full_name);

  function openDatePicker() {
    if (datePickerDisabled) return;
    if (dateInputRef.current?.showPicker) {
      dateInputRef.current.showPicker();
    } else {
      dateInputRef.current?.focus();
      dateInputRef.current?.click();
    }
  }

  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-10">
      {/* Mobile compact brand bar matching Pages 11-13 */}
      <div className="md:hidden flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <span className="text-lg font-bold tracking-tight text-brand-navy">BizLedger</span>
        <div className="flex items-center gap-2">
          <div
            title={`${user?.full_name || ""} · ${user?.store_name || ""}`}
            className="h-8 w-8 rounded-full bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 flex items-center justify-center"
          >
            {initials}
          </div>
          <button
            type="button"
            aria-label="Log out"
            onClick={onLogout}
            className="h-8 w-8 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-center justify-center"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Page Title + Business Date Picker + Desktop User Chip */}
      <div className="px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 sm:gap-4">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">{title}</h1>

          <div className="relative">
            <button
              type="button"
              disabled={datePickerDisabled}
              onClick={openDatePicker}
              aria-label={`Change business date (${formatBusinessDate(businessDate)})`}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed px-3 py-1.5 text-sm font-medium text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
            >
              <Calendar className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <span>{formatBusinessDate(businessDate)}</span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            </button>
            <input
              ref={dateInputRef}
              type="date"
              aria-label="Business date"
              disabled={datePickerDisabled}
              value={businessDate}
              onChange={(e) => {
                if (!datePickerDisabled && e.target.value) setBusinessDate(e.target.value);
              }}
              className="sr-only"
              tabIndex={-1}
            />
          </div>
        </div>

        <div className="hidden md:flex items-center gap-3">
          <div className="h-9 w-9 rounded-full bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 flex items-center justify-center">
            {initials}
          </div>
          <div className="leading-tight">
            <p className="text-sm font-semibold text-slate-900">{user?.full_name}</p>
            <p className="text-xs text-slate-500">{user?.store_name}</p>
          </div>
        </div>
      </div>
    </header>
  );
}

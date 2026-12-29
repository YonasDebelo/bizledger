import { useRef } from "react";
import { Calendar, ChevronDown, LogOut } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useBusinessDate } from "../../context/DateContext";
import { useI18n } from "../../context/I18nContext";
import LanguageSwitcher from "../common/LanguageSwitcher";

function getInitials(fullName) {
  if (!fullName) return "U";
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function TopHeader({ title, datePickerDisabled = false, onLogout }) {
  const { user } = useAuth();
  const { businessDate, setBusinessDate } = useBusinessDate();
  const { t, formatDate } = useI18n();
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
    <header className="no-print bg-white border-b border-slate-200 sticky top-0 z-10">
      {/* Mobile & tablet compact brand bar */}
      <div className="lg:hidden flex items-center justify-between gap-2 px-3 sm:px-6 py-2.5 border-b border-slate-100">
        <span className="text-base sm:text-lg font-bold tracking-tight text-brand-navy shrink-0">
          {t("common.appName")}
        </span>
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
          <LanguageSwitcher compact id="header-lang-mobile" />
          <div className="hidden sm:block text-right leading-tight">
            <p className="text-xs font-semibold text-slate-900">{user?.full_name}</p>
            <p className="text-[11px] text-slate-500">{user?.store_name}</p>
          </div>
          <div
            title={`${user?.full_name || ""} · ${user?.store_name || ""}`}
            className="hidden min-[360px]:flex h-8 w-8 rounded-full bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 items-center justify-center shrink-0"
          >
            {initials}
          </div>
          <button
            type="button"
            aria-label={t("nav.logout")}
            onClick={onLogout}
            className="min-h-[38px] min-w-[38px] px-2 sm:px-3 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-center justify-center gap-1.5 text-xs font-medium transition-colors duration-150 shrink-0"
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">{t("nav.logout")}</span>
          </button>
        </div>
      </div>

      {/* Page Title + Business Date Picker + Desktop Controls */}
      <div className="px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-4 min-w-0">
          <h1 className="text-lg sm:text-2xl font-bold tracking-tight text-brand-navy break-words">
            {title}
          </h1>

          <div className="relative">
            <button
              type="button"
              disabled={datePickerDisabled}
              onClick={openDatePicker}
              aria-label={t("nav.changeDate", { date: formatDate(businessDate) })}
              className="min-h-[40px] sm:min-h-[38px] inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 disabled:opacity-50 disabled:cursor-not-allowed px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors duration-150"
            >
              <Calendar className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">{formatDate(businessDate)}</span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
            </button>
            <input
              ref={dateInputRef}
              type="date"
              aria-label={t("nav.businessDate")}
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

        <div className="hidden lg:flex items-center gap-3.5">
          <LanguageSwitcher id="header-lang-desktop" />
          <div className="flex items-center gap-2.5 pl-3 border-l border-slate-200">
            <div className="h-9 w-9 rounded-full bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 flex items-center justify-center shrink-0">
              {initials}
            </div>
            <div className="leading-tight">
              <p className="text-sm font-semibold text-slate-900">{user?.full_name}</p>
              <p className="text-xs text-slate-500">{user?.store_name}</p>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}

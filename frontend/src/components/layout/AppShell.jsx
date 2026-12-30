import { useAuth } from "../../context/AuthContext";
import { useI18n } from "../../context/I18nContext";
import DemoBanner from "../demo/DemoBanner";
import MobileBottomNav from "./MobileBottomNav";
import Sidebar from "./Sidebar";
import TopHeader from "./TopHeader";

export default function AppShell({ title, datePickerDisabled = false, children }) {
  const { logout } = useAuth();
  const { t } = useI18n();

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      <a
        href="#main-content"
        className="no-print sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-xl focus:bg-brand-navy focus:px-4 focus:py-2.5 focus:text-sm focus:font-semibold focus:text-white focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-white"
      >
        {t("common.skipToContent")}
      </a>

      <Sidebar onLogout={logout} />

      <div className="print-layout-reset flex-1 lg:pl-56 xl:pl-64 flex flex-col min-w-0">
        <DemoBanner />
        <TopHeader title={title} datePickerDisabled={datePickerDisabled} onLogout={logout} />
        <main
          id="main-content"
          tabIndex={-1}
          className="print-layout-reset flex-1 px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-8 max-w-7xl w-full mx-auto focus:outline-none"
        >
          {children}
        </main>
      </div>

      <MobileBottomNav />
    </div>
  );
}

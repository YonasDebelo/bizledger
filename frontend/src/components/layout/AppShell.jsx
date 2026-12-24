import { useAuth } from "../../context/AuthContext";
import MobileBottomNav from "./MobileBottomNav";
import Sidebar from "./Sidebar";
import TopHeader from "./TopHeader";

export default function AppShell({ title, datePickerDisabled = false, children }) {
  const { logout } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col md:flex-row">
      <Sidebar onLogout={logout} />

      <div className="flex-1 md:pl-64 flex flex-col min-w-0">
        <TopHeader title={title} datePickerDisabled={datePickerDisabled} onLogout={logout} />
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 pb-24 md:pb-8 max-w-7xl w-full mx-auto">
          {children}
        </main>
      </div>

      <MobileBottomNav />
    </div>
  );
}

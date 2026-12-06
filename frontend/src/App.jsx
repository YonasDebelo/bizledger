import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Loader2, LogOut, Store } from "lucide-react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import AuthPage from "./pages/AuthPage";

function ProtectedSessionPlaceholder() {
  const { user, logout } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-sm p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-brand-navy text-white flex items-center justify-center">
            <Store className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-brand-navy">{user.store_name}</h1>
            <p className="text-xs text-slate-500">
              Signed in as {user.full_name} ({user.email})
            </p>
          </div>
        </div>

        <p className="text-sm text-slate-600">
          Phase 2 authentication is active via HttpOnly cookie and CSRF protection.
          Ledger and dashboard screens will be added in Phases 3–5.
        </p>

        <button
          type="button"
          onClick={logout}
          className="w-full rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-800 font-medium text-sm py-2.5 px-4 transition-colors flex items-center justify-center gap-2"
        >
          <LogOut className="h-4 w-4" />
          <span>Log out</span>
        </button>
      </div>
    </div>
  );
}

function AppRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-brand-blue" />
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <AuthPage />} />
      <Route
        path="/"
        element={user ? <ProtectedSessionPlaceholder /> : <Navigate to="/login" replace />}
      />
      <Route path="*" element={<Navigate to={user ? "/" : "/login"} replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}

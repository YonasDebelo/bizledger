import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { DateProvider } from "./context/DateContext";
import { I18nProvider } from "./context/I18nContext";
import AnalyticsPage from "./pages/AnalyticsPage";
import AuthPage from "./pages/AuthPage";
import CustomerCreditPage from "./pages/CustomerCreditPage";
import CustomerDetailPage from "./pages/CustomerDetailPage";
import DailyClosingPage from "./pages/DailyClosingPage";
import DashboardPage from "./pages/DashboardPage";
import DemoLandingPage from "./pages/DemoLandingPage";
import TransactionsPage from "./pages/TransactionsPage";

function ProtectedRoute({ children }) {
  const { user, demoMode } = useAuth();
  if (!user) {
    return <Navigate to={demoMode ? "/demo" : "/login"} replace />;
  }
  return children;
}

function AppContent() {
  const { user, loading, demoMode, demoDataVersion } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-brand-blue" />
      </div>
    );
  }

  return (
    <DateProvider key={`${user?.id ?? "anon"}-${demoDataVersion}`}>
      <Routes>
        <Route path="/demo" element={user ? <Navigate to="/" replace /> : <DemoLandingPage />} />
        <Route
          path="/login"
          element={
            user ? (
              <Navigate to="/" replace />
            ) : demoMode ? (
              <Navigate to="/demo" replace />
            ) : (
              <AuthPage />
            )
          }
        />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <DashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/transactions"
          element={
            <ProtectedRoute>
              <TransactionsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/credit"
          element={
            <ProtectedRoute>
              <CustomerCreditPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/credit/:customerId"
          element={
            <ProtectedRoute>
              <CustomerDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/analytics"
          element={
            <ProtectedRoute>
              <AnalyticsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/closing"
          element={
            <ProtectedRoute>
              <DailyClosingPage />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to={user ? "/" : demoMode ? "/demo" : "/login"} replace />} />
      </Routes>
    </DateProvider>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <I18nProvider>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </I18nProvider>
    </BrowserRouter>
  );
}

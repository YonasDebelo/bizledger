import { useCallback, useEffect, useState } from "react";
import { Activity, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { closingsApi } from "../api/closingsApi";
import { dashboardApi } from "../api/dashboardApi";
import ReconciliationBanner from "../components/closing/ReconciliationBanner";
import KpiCard from "../components/common/KpiCard";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import CashMovementsBreakdown from "../components/dashboard/CashMovementsBreakdown";
import PaymentMethodBreakdown from "../components/dashboard/PaymentMethodBreakdown";
import RecentTransactionsCard from "../components/dashboard/RecentTransactionsCard";
import AppShell from "../components/layout/AppShell";
import { useBusinessDate } from "../context/DateContext";
import { formatCurrency } from "../utils/formatters";

export default function DashboardPage() {
  const { businessDate } = useBusinessDate();
  const [summary, setSummary] = useState(null);
  const [closing, setClosing] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [summaryData, closingData] = await Promise.all([
        dashboardApi.getSummary(businessDate),
        closingsApi.getByDate(businessDate),
      ]);
      setSummary(summaryData);
      setClosing(closingData);
    } catch (err) {
      setError(err.message || "Failed to load dashboard summary.");
    } finally {
      setLoading(false);
    }
  }, [businessDate]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const isNegativeNet = summary && String(summary.net_movement).startsWith("-");
  const hasExpectedCash = closing && closing.expected_cash !== null;
  const isNegativeExpected = hasExpectedCash && String(closing.expected_cash).startsWith("-");

  return (
    <AppShell title="Dashboard">
      {loading ? (
        <LoadingState message="Loading dashboard summary..." />
      ) : error ? (
        <ErrorState
          title="Failed to load data"
          description={error}
          onRetry={loadDashboard}
        />
      ) : (
        summary && (
          <div className="space-y-6">
            {/* 4-Card KPI Grid */}
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
              <KpiCard
                title="Total income"
                value={formatCurrency(summary.total_income)}
                sublabel="All operating income"
                icon={TrendingUp}
                iconBgClass="bg-emerald-50 text-emerald-600"
                valueClass="text-emerald-600"
              />
              <KpiCard
                title="Total expenses"
                value={formatCurrency(summary.total_expenses)}
                sublabel="All operating expenses"
                icon={TrendingDown}
                iconBgClass="bg-red-50 text-red-600"
                valueClass="text-slate-900"
              />
              <KpiCard
                title="Net operating movement"
                value={formatCurrency(summary.net_movement, { signed: true })}
                sublabel="Income minus expenses"
                icon={Activity}
                iconBgClass={
                  isNegativeNet
                    ? "bg-red-50 text-red-600"
                    : "bg-emerald-50 text-emerald-600"
                }
                valueClass={isNegativeNet ? "text-red-600" : "text-emerald-600"}
              />
              <KpiCard
                title="Expected cash"
                value={hasExpectedCash ? formatCurrency(closing.expected_cash) : "Not set"}
                sublabel={
                  closing?.status === "closed"
                    ? "Day closed"
                    : hasExpectedCash
                      ? "Opening + Drawer net"
                      : "Set opening cash in Daily closing"
                }
                icon={Wallet}
                iconBgClass={isNegativeExpected ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-brand-blue"}
                valueClass={
                  isNegativeExpected
                    ? "text-amber-800"
                    : hasExpectedCash
                      ? "text-slate-900"
                      : "text-slate-600"
                }
              />
            </div>

            <ReconciliationBanner closing={closing} />

            <CashMovementsBreakdown summary={summary} />

            <PaymentMethodBreakdown summary={summary} />

            <RecentTransactionsCard
              transactions={summary.recent_transactions || []}
              totalCount={summary.transaction_count}
              businessDate={summary.business_date}
            />
          </div>
        )
      )}
    </AppShell>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Activity, ListChecks, TrendingDown, TrendingUp } from "lucide-react";
import { dashboardApi } from "../api/dashboardApi";
import KpiCard from "../components/common/KpiCard";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import PaymentMethodBreakdown from "../components/dashboard/PaymentMethodBreakdown";
import RecentTransactionsCard from "../components/dashboard/RecentTransactionsCard";
import AppShell from "../components/layout/AppShell";
import { useBusinessDate } from "../context/DateContext";
import { formatBusinessDate, formatCurrency } from "../utils/formatters";

export default function DashboardPage() {
  const { businessDate } = useBusinessDate();
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await dashboardApi.getSummary(businessDate);
      setSummary(data);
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
            {/* 4-Card KPI Grid matching Pages 1 & 11 */}
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
              <KpiCard
                title="Total income"
                value={formatCurrency(summary.total_income)}
                sublabel="All completed income"
                icon={TrendingUp}
                iconBgClass="bg-emerald-50 text-emerald-600"
                valueClass="text-emerald-600"
              />
              <KpiCard
                title="Total expenses"
                value={formatCurrency(summary.total_expenses)}
                sublabel="All completed expenses"
                icon={TrendingDown}
                iconBgClass="bg-red-50 text-red-600"
                valueClass="text-slate-900"
              />
              <KpiCard
                title="Net movement"
                value={formatCurrency(summary.net_movement, { signed: true })}
                sublabel="Income − Expenses"
                icon={Activity}
                iconBgClass={
                  isNegativeNet
                    ? "bg-red-50 text-red-600"
                    : "bg-emerald-50 text-emerald-600"
                }
                valueClass={isNegativeNet ? "text-red-600" : "text-emerald-600"}
              />
              <KpiCard
                title="Transactions"
                value={String(summary.transaction_count)}
                sublabel={formatBusinessDate(summary.business_date)}
                icon={ListChecks}
                iconBgClass="bg-blue-50 text-brand-blue"
                valueClass="text-slate-900"
              />
            </div>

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

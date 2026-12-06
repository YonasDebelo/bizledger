import { ArrowRight, BarChart3 } from "lucide-react";
import { Link } from "react-router-dom";
import AppShell from "../components/layout/AppShell";
import { useBusinessDate } from "../context/DateContext";
import { formatBusinessDate } from "../utils/formatters";

export default function DashboardPage() {
  const { businessDate } = useBusinessDate();

  return (
    <AppShell title="Dashboard">
      <div className="rounded-2xl bg-white border border-slate-200 p-6 sm:p-8 space-y-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-blue-50 text-brand-blue flex items-center justify-center shrink-0">
            <BarChart3 className="h-5 w-5" />
          </div>
          <div>
            <span className="inline-block rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 mb-1.5">
              Phase 4 Placeholder
            </span>
            <h2 className="text-lg font-bold text-slate-900">
              Dashboard summary for {formatBusinessDate(businessDate)}
            </h2>
            <p className="mt-1 text-sm text-slate-600 max-w-xl">
              Authoritative daily income, expenses, net movement, and expected cash KPIs will be
              connected here in Phase 4. Use the Transactions ledger to record and manage entries.
            </p>
          </div>
        </div>

        <div>
          <Link
            to="/transactions"
            className="inline-flex items-center gap-2 rounded-xl bg-brand-blue hover:bg-brand-blueHover text-white font-semibold text-sm px-4 py-2.5 transition-colors"
          >
            <span>Go to Transactions</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </AppShell>
  );
}

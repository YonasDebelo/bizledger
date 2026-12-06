import { useEffect, useState } from "react";
import { CheckCircle2, AlertCircle, Wallet } from "lucide-react";
import { formatBusinessDate, formatCurrency, getLocalIsoDate } from "./utils/formatters";

export default function App() {
  const [health, setHealth] = useState({ state: "loading", detail: "Checking API..." });
  const today = getLocalIsoDate();

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!active) return;
        if (res.ok) {
          setHealth({ state: "ok", detail: `API ${data.status} · DB ${data.database}` });
        } else {
          setHealth({ state: "error", detail: data.detail || "API unavailable" });
        }
      })
      .catch(() => {
        if (active) {
          setHealth({ state: "error", detail: "Backend server not reachable" });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-sm p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-brand-navy text-white flex items-center justify-center">
            <Wallet className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">BizLedger</h1>
            <p className="text-xs text-slate-500">Phase 1 Foundation · {formatBusinessDate(today)}</p>
          </div>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-slate-500">Currency formatter</span>
            <span className="font-semibold text-slate-900">{formatCurrency("25430.00")}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">Signed shortfall</span>
            <span className="font-semibold text-red-600">{formatCurrency("-720.00")}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 text-sm">
          {health.state === "ok" ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
          )}
          <span className="text-slate-700">{health.detail}</span>
        </div>
      </div>
    </div>
  );
}

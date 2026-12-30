import { useState } from "react";
import { FlaskConical, Loader2, LogOut, RotateCcw } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useI18n } from "../../context/I18nContext";

export default function DemoBanner() {
  const { user, resetDemo, exitDemo } = useAuth();
  const { t, tError } = useI18n();
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [error, setError] = useState("");

  if (!user?.is_demo) return null;

  async function handleConfirmReset() {
    if (resetting || exiting) return;
    setError("");
    setResetting(true);
    try {
      await resetDemo();
      setConfirmingReset(false);
    } catch (err) {
      setError(tError(err, "demo.resetFailed"));
    } finally {
      setResetting(false);
    }
  }

  async function handleExit() {
    if (resetting || exiting) return;
    setError("");
    setExiting(true);
    try {
      await exitDemo();
    } catch (err) {
      setError(tError(err, "demo.exitFailed"));
      setExiting(false);
    }
  }

  return (
    <div
      role="region"
      aria-label={t("demo.bannerAria")}
      className="no-print bg-amber-50 border-b border-amber-200 px-3 sm:px-6 lg:px-8 py-2 text-amber-950"
    >
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-start sm:items-center gap-2 min-w-0">
          <FlaskConical className="h-4 w-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
          <div className="min-w-0 text-xs leading-snug">
            <span className="font-semibold">{t("demo.bannerText")}</span>
            <span className="hidden md:inline text-amber-900"> — {t("demo.bannerSubtext")}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={resetting || exiting}
            onClick={() => {
              setError("");
              setConfirmingReset((prev) => !prev);
            }}
            className="min-h-[34px] inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100/70 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 transition-colors"
          >
            {resetting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{resetting ? t("demo.resetting") : t("demo.resetButton")}</span>
          </button>

          <button
            type="button"
            disabled={resetting || exiting}
            onClick={handleExit}
            className="min-h-[34px] inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-950 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-800 transition-colors"
          >
            {exiting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
            ) : (
              <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{exiting ? t("demo.exiting") : t("demo.exitButton")}</span>
          </button>
        </div>
      </div>

      {confirmingReset && (
        <div
          role="alertdialog"
          aria-labelledby="demo-reset-title"
          aria-describedby="demo-reset-body"
          className="max-w-7xl mx-auto mt-2 rounded-xl border border-amber-300 bg-white p-3 flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="min-w-0 flex-1">
            <p id="demo-reset-title" className="text-xs font-semibold text-slate-900">
              {t("demo.resetConfirmTitle")}
            </p>
            <p id="demo-reset-body" className="text-xs text-slate-600 mt-0.5">
              {t("demo.resetConfirmBody")}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={resetting}
              onClick={() => setConfirmingReset(false)}
              className="min-h-[34px] rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={resetting}
              onClick={handleConfirmReset}
              className="min-h-[34px] rounded-lg bg-brand-blue hover:bg-brand-blueHover px-3 py-1 text-xs font-semibold text-white disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              {resetting ? t("demo.resetting") : t("demo.resetConfirmAction")}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="max-w-7xl mx-auto mt-1.5 text-xs font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

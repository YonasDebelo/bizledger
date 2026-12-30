import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  CalendarCheck,
  Clock,
  FlaskConical,
  Globe,
  HandCoins,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import LanguageSwitcher from "../components/common/LanguageSwitcher";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../context/I18nContext";

function createInitKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export default function DemoLandingPage() {
  const {
    demoMode,
    demoSessionTtlMinutes,
    sessionExpiredReason,
    clearSessionExpiredReason,
    launchDemo,
  } = useAuth();
  const { t, tError } = useI18n();
  const navigate = useNavigate();

  const [launching, setLaunching] = useState(false);
  const [slowStart, setSlowStart] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const inFlightRef = useRef(false);
  const pendingInitKeyRef = useRef(null);
  const slowTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
      }
    };
  }, []);

  async function handleLaunch() {
    if (inFlightRef.current || !demoMode) return;
    inFlightRef.current = true;
    setErrorMessage("");
    setSlowStart(false);
    setLaunching(true);
    clearSessionExpiredReason();

    // Reuse one initialization key if retrying after an uncertain timeout/network failure.
    if (!pendingInitKeyRef.current) {
      pendingInitKeyRef.current = createInitKey();
    }

    slowTimerRef.current = setTimeout(() => {
      setSlowStart(true);
    }, 3000);

    try {
      await launchDemo({ idempotencyKey: pendingInitKeyRef.current });
      pendingInitKeyRef.current = null;
      navigate("/", { replace: true });
    } catch (err) {
      if (err?.name === "AbortError") {
        setErrorMessage(t("demo.launchTimeout"));
      } else {
        // Explicit server rejection means no workspace was created; generate a fresh key next click.
        if (typeof err?.status === "number" && err.status >= 400 && err.status < 500) {
          pendingInitKeyRef.current = null;
        }
        setErrorMessage(tError(err, "demo.launchFailed"));
      }
    } finally {
      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }
      setSlowStart(false);
      setLaunching(false);
      inFlightRef.current = false;
    }
  }

  const ttlMinutes = demoSessionTtlMinutes || 120;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 py-6 sm:py-10 gap-4">
      <div className="w-full max-w-[560px] flex items-center justify-between gap-3">
        <span className="text-lg font-bold tracking-tight text-brand-navy">{t("common.appName")}</span>
        <LanguageSwitcher id="demo-language-select" />
      </div>

      <main
        id="main-content"
        className="w-full max-w-[560px] rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden"
      >
        <div className="bg-brand-navy px-5 sm:px-8 py-6 text-white">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold tracking-wide">
            <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{t("demo.badge")}</span>
          </div>
          <h1 className="mt-3 text-2xl sm:text-3xl font-bold tracking-tight leading-tight">
            {t("demo.landingTitle")}
          </h1>
          <p className="mt-2 text-sm text-slate-200 leading-relaxed">
            {t("demo.landingSubtitle")}
          </p>
        </div>

        <div className="p-5 sm:p-8 space-y-5">
          {sessionExpiredReason === "demo_expired" && (
            <div
              role="status"
              className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-amber-950"
            >
              <Clock className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0 text-xs leading-relaxed">
                <p className="font-semibold">{t("demo.expiredTitle")}</p>
                <p className="mt-0.5 text-amber-900">{t("demo.expiredBody")}</p>
              </div>
            </div>
          )}

          {!demoMode ? (
            <div className="space-y-4">
              <div
                role="status"
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex items-start gap-2.5 text-slate-800"
              >
                <AlertCircle className="h-4 w-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0 text-sm">
                  <p className="font-semibold">{t("demo.disabledTitle")}</p>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    {t("demo.disabledBody")}
                  </p>
                </div>
              </div>
              <Link
                to="/login"
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-brand-blue hover:bg-brand-blueHover px-5 py-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors"
              >
                <span>{t("demo.goToLogin")}</span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <>
              <ul className="space-y-2.5 text-sm text-slate-700">
                <li className="flex items-start gap-2.5">
                  <CalendarCheck className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{t("demo.highlightCash")}</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <HandCoins className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{t("demo.highlightCredit")}</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Globe className="h-4 w-4 text-brand-blue shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{t("demo.highlightLanguages")}</span>
                </li>
              </ul>

              {errorMessage && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 p-3.5 flex items-start gap-2.5 text-red-900"
                >
                  <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                  <p className="text-xs leading-relaxed font-medium">{errorMessage}</p>
                </div>
              )}

              <button
                type="button"
                disabled={launching}
                onClick={handleLaunch}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-65 px-5 py-3 text-sm font-semibold text-white shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors"
              >
                {launching ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
                    <span>{t("demo.launching")}</span>
                  </>
                ) : (
                  <>
                    <span>{errorMessage ? t("demo.retryLaunch") : t("demo.launchButton")}</span>
                    <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </>
                )}
              </button>

              {launching && slowStart && (
                <p role="status" className="text-xs text-slate-600 text-center leading-relaxed">
                  {t("demo.coldStartHint")}
                </p>
              )}

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex items-start gap-2.5">
                <ShieldCheck className="h-4 w-4 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="min-w-0 text-xs text-slate-600 leading-relaxed">
                  <p className="font-semibold text-slate-800">{t("demo.disclaimerTitle")}</p>
                  <p className="mt-0.5">{t("demo.disclaimerBody", { minutes: ttlMinutes })}</p>
                </div>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

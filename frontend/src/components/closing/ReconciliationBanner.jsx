import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Info,
  Lock,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useI18n } from "../../context/I18nContext";
import {
  formatEquationTerm,
  formatSignedEquationValue,
  hasAnyNonZeroCashMovement,
  isNonZeroDecimal,
} from "../../utils/dashboardDisplay";
import { computeNetCashMovementsPreview } from "../../utils/reconciliationPreview";

function BusinessDayStatusBadge({ closing, t }) {
  if (closing?.status === "closed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
        <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{t("common.closed")}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-brand-navy">
      <CircleDot className="h-3 w-3 shrink-0 text-brand-blue" aria-hidden="true" />
      <span>{t("common.open")}</span>
    </span>
  );
}

function getLocalizedReconStatus(closing, t) {
  if (!closing || closing.opening_cash === null || closing.opening_cash === undefined) {
    return {
      key: "opening_required",
      label: t("closing.openingRequired"),
      tone: closing?.opening_cash_status === "previous_day_open" ? "amber" : "blue",
    };
  }
  if (closing.counted_cash === null || closing.counted_cash === undefined) {
    return { key: "not_counted", label: t("closing.notCounted"), tone: "slate" };
  }
  if (closing.difference_status === "shortfall") {
    return { key: "shortfall", label: t("closing.shortfall"), tone: "red" };
  }
  if (closing.difference_status === "overage") {
    return { key: "overage", label: t("closing.overage"), tone: "amber" };
  }
  return { key: "balanced", label: t("closing.balanced"), tone: "emerald" };
}

function getLocalizedClosingAction(closing, t, formatDate) {
  if (!closing) {
    return { stateKey: "no_opening", message: t("closing.actionNoOpening"), primaryLabel: t("closing.actionNoOpeningBtn"), ctaVariant: "primary" };
  }
  if (closing.status === "closed") {
    return { stateKey: "closed", message: t("closing.actionClosed", { date: formatDate(closing.business_date) }), primaryLabel: t("closing.actionClosedBtn"), ctaVariant: "secondary" };
  }
  if (closing.opening_cash_status === "previous_day_open") {
    return {
      stateKey: "previous_day_open",
      message: t("closing.actionPrevOpen", { date: closing.previous_open_date ? formatDate(closing.previous_open_date) : "—" }),
      primaryLabel: t("closing.actionNoOpeningBtn"),
      ctaVariant: "primary",
    };
  }
  if (closing.opening_cash === null || closing.opening_cash === undefined) {
    return { stateKey: "no_opening", message: t("closing.actionNoOpening"), primaryLabel: t("closing.actionNoOpeningBtn"), ctaVariant: "primary" };
  }
  if (closing.difference_status === "shortfall") {
    return { stateKey: "shortfall", message: t("closing.actionShortfall"), primaryLabel: t("closing.actionShortfallBtn"), ctaVariant: "warning" };
  }
  if (closing.difference_status === "overage") {
    return { stateKey: "overage", message: t("closing.actionOverage"), primaryLabel: t("closing.actionOverageBtn"), ctaVariant: "warning" };
  }
  if (closing.counted_cash === null || closing.counted_cash === undefined) {
    return { stateKey: "open_no_count", message: t("closing.actionNoCount"), primaryLabel: t("closing.actionNoCountBtn"), ctaVariant: "primary" };
  }
  return { stateKey: "ready_to_close", message: t("closing.actionReady"), primaryLabel: t("closing.actionReadyBtn"), ctaVariant: "primary" };
}

function getLocalizedProvenance(closing, t, formatDate) {
  if (!closing) return null;
  if (closing.opening_cash_status === "carried_forward" && closing.carried_from_date) {
    return t("closing.carriedForwardFrom", { date: formatDate(closing.carried_from_date) });
  }
  if (closing.opening_cash_status === "set") {
    return t("closing.savedOpeningBalance");
  }
  return null;
}

function getLocalizedMismatch(closing, t, formatDate, formatMoney) {
  if (
    !closing ||
    !closing.opening_cash_mismatch ||
    !closing.prior_closed_date ||
    closing.prior_closed_counted_cash === null ||
    closing.prior_closed_counted_cash === undefined
  ) {
    return null;
  }
  return {
    title: t("closing.mismatchTitle"),
    message: t("closing.mismatchMessage", {
      saved: closing.opening_cash !== null && closing.opening_cash !== undefined ? formatMoney(closing.opening_cash) : t("common.notSet"),
      date: formatDate(closing.prior_closed_date),
      prior: formatMoney(closing.prior_closed_counted_cash),
    }),
  };
}

function ReconciliationStatusBadge({ statusInfo }) {
  const toneClasses = {
    emerald: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
    red: "bg-red-50 text-red-700 border-red-200/80",
    amber: "bg-amber-50 text-amber-800 border-amber-200/80",
    blue: "bg-blue-50 text-brand-navy border-blue-200/80",
    slate: "bg-white text-slate-700 border-slate-200",
  };

  const IconComponent =
    statusInfo.key === "shortfall" || statusInfo.tone === "amber"
      ? AlertTriangle
      : statusInfo.tone === "emerald"
        ? CheckCircle2
        : Info;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold ${
        toneClasses[statusInfo.tone] || toneClasses.slate
      }`}
    >
      <IconComponent className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{statusInfo.label}</span>
    </span>
  );
}

export default function ReconciliationBanner({ closing }) {
  const { t, formatDate, formatMoney } = useI18n();
  const hasMovements = hasAnyNonZeroCashMovement(closing);
  const [movementsExpanded, setMovementsExpanded] = useState(hasMovements);

  // Sync expansion automatically when switching dates or when movements appear/disappear.
  useEffect(() => {
    setMovementsExpanded(hasMovements);
  }, [closing?.business_date, hasMovements]);

  if (!closing) return null;

  const isClosed = closing.status === "closed";
  const hasOpening = closing.opening_cash !== null && closing.opening_cash !== undefined;
  const hasCounted = closing.counted_cash !== null && closing.counted_cash !== undefined;
  const isShortfall = closing.difference_status === "shortfall";
  const isOverage = closing.difference_status === "overage";
  const provenanceLabel = getLocalizedProvenance(closing, t, formatDate);
  const mismatchAdvisory = getLocalizedMismatch(closing, t, formatDate, formatMoney);
  const action = getLocalizedClosingAction(closing, t, formatDate);
  const reconStatus = getLocalizedReconStatus(closing, t);

  const bw = closing.bank_withdrawals ?? "0.00";
  const oc = closing.owner_contributions ?? "0.00";
  const bd = closing.bank_deposits ?? "0.00";
  const ow = closing.owner_withdrawals ?? "0.00";
  const netCashMovements = computeNetCashMovementsPreview(closing) ?? "0.00";
  const formattedNetMovements = formatSignedEquationValue(netCashMovements);
  const isNegativeExpected =
    hasOpening && closing.expected_cash !== null && String(closing.expected_cash).startsWith("-");

  const noticeClasses = {
    closed: "bg-emerald-50/80 text-emerald-900",
    previous_day_open: "bg-amber-50/90 text-amber-950",
    shortfall: "bg-amber-50/90 text-amber-950",
    overage: "bg-amber-50/90 text-amber-950",
    no_opening: "bg-blue-50/80 text-brand-navy",
    open_no_count: "bg-blue-50/70 text-brand-navy",
    ready_to_close: "bg-blue-50/80 text-brand-navy",
  };

  const ctaClasses =
    action.ctaVariant === "secondary"
      ? "border border-slate-300 bg-white hover:bg-slate-50 text-slate-800"
      : action.ctaVariant === "warning"
        ? "bg-amber-700 hover:bg-amber-800 text-white"
        : "bg-brand-blue hover:bg-brand-blueHover text-white";

  const expectedSublabel = isClosed
    ? t("dashboard.expectedClosedSublabel")
    : hasOpening
      ? t("dashboard.expectedOpenSublabel")
      : t("dashboard.expectedUnsetSublabel");

  return (
    <section
      aria-labelledby="reconciliation-heading"
      className="rounded-2xl bg-white border border-slate-200/90 p-4 sm:p-6 shadow-[0_1px_2px_rgba(15,29,64,0.04)] space-y-5 overflow-hidden"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-slate-200/80">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 id="reconciliation-heading" className="text-base font-semibold tracking-tight text-brand-navy">
            {t("closing.bannerTitle")}
          </h2>
          <BusinessDayStatusBadge closing={closing} t={t} />
        </div>
        {provenanceLabel && (
          <span className="text-xs font-medium text-slate-500">{provenanceLabel}</span>
        )}
      </div>

      {/* Main Responsive Two-Column Drawer Reconciliation */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Left: Accountable Cash Equation */}
        <div className="lg:col-span-7 space-y-4 min-w-0">
          <div className="space-y-2.5 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <span className="text-slate-700 font-medium">{t("closing.openingCash")}</span>
              <span
                className={`font-semibold tabular-nums whitespace-nowrap ${
                  hasOpening ? "text-slate-900" : "text-slate-500"
                }`}
              >
                {hasOpening ? formatMoney(closing.opening_cash) : t("common.notSet")}
              </span>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <span className="text-slate-600">{t("closing.cashIncome")}</span>
              <span
                className={`font-semibold tabular-nums whitespace-nowrap ${
                  isNonZeroDecimal(closing.cash_income) ? "text-emerald-700" : "text-slate-600"
                }`}
              >
                {formatEquationTerm(closing.cash_income, "in")}
              </span>
            </div>

            {isNonZeroDecimal(closing.credit_initial_cash) && (
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="text-slate-600">{t("closing.creditInitialCash")}</span>
                <span className="font-semibold tabular-nums whitespace-nowrap text-emerald-700">
                  {formatEquationTerm(closing.credit_initial_cash, "in")}
                </span>
              </div>
            )}

            {isNonZeroDecimal(closing.credit_repayments_cash) && (
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="text-slate-600">{t("closing.creditRepaymentsCash")}</span>
                <span className="font-semibold tabular-nums whitespace-nowrap text-emerald-700">
                  {formatEquationTerm(closing.credit_repayments_cash, "in")}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <span className="text-slate-600">{t("closing.cashExpenses")}</span>
              <span
                className={`font-semibold tabular-nums whitespace-nowrap ${
                  isNonZeroDecimal(closing.cash_expenses) ? "text-red-600" : "text-slate-600"
                }`}
              >
                {formatEquationTerm(closing.cash_expenses, "out")}
              </span>
            </div>

            {/* Physical Cash Movements (Bank & Owner Transfers) */}
            <div className="pt-2.5 border-t border-slate-200/70 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <button
                  type="button"
                  aria-expanded={movementsExpanded}
                  aria-controls="cash-movements-equation-breakdown"
                  onClick={() => setMovementsExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 text-left text-xs font-semibold text-slate-700 hover:text-brand-blue py-1 -my-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors duration-150"
                >
                  <span>{t("closing.cashMovementsGroup")}</span>
                  {movementsExpanded ? (
                    <ChevronUp className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                  )}
                </button>
                <span className="text-xs font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                  {movementsExpanded ? t("closing.netLabel", { amount: formattedNetMovements }) : formattedNetMovements}
                </span>
              </div>

              {movementsExpanded && (
                <div
                  id="cash-movements-equation-breakdown"
                  className="biz-panel-reveal pl-3 border-l-2 border-slate-200 space-y-1.5 text-xs sm:text-sm"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-slate-600">{t("closing.bankWithdrawals")}</span>
                    <span
                      className={`font-medium tabular-nums whitespace-nowrap ${
                        isNonZeroDecimal(bw) ? "text-brand-navy" : "text-slate-500"
                      }`}
                    >
                      {formatEquationTerm(bw, "in")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-slate-600">{t("closing.ownerContributions")}</span>
                    <span
                      className={`font-medium tabular-nums whitespace-nowrap ${
                        isNonZeroDecimal(oc) ? "text-brand-navy" : "text-slate-500"
                      }`}
                    >
                      {formatEquationTerm(oc, "in")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-slate-600">{t("closing.bankDeposits")}</span>
                    <span
                      className={`font-medium tabular-nums whitespace-nowrap ${
                        isNonZeroDecimal(bd) ? "text-slate-800" : "text-slate-500"
                      }`}
                    >
                      {formatEquationTerm(bd, "out")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-slate-600">{t("closing.ownerWithdrawals")}</span>
                    <span
                      className={`font-medium tabular-nums whitespace-nowrap ${
                        isNonZeroDecimal(ow) ? "text-slate-800" : "text-slate-500"
                      }`}
                    >
                      {formatEquationTerm(ow, "out")}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Expected Drawer Cash Total */}
          <div className="rounded-xl bg-slate-50/90 px-3.5 py-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <div>
              <span className="text-sm sm:text-base font-bold text-slate-900">
                {t("closing.expectedCash")}
              </span>
              <p className="text-[11px] text-slate-600 mt-0.5">{expectedSublabel}</p>
            </div>
            <span
              className={`text-lg sm:text-xl font-bold tabular-nums whitespace-nowrap ${
                isNegativeExpected
                  ? "text-amber-800"
                  : hasOpening
                    ? "text-brand-navy"
                    : "text-slate-600"
              }`}
            >
              {hasOpening ? formatMoney(closing.expected_cash) : "—"}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500">
            {t("closing.equationFootnote")}
          </p>
        </div>

        {/* Right: Physical Count, Variance & Contextual Next Action */}
        <div className="lg:col-span-5 lg:border-l lg:border-slate-200/80 lg:pl-7 flex flex-col gap-3.5 min-w-0">
          <div className="rounded-xl bg-slate-50/90 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 whitespace-nowrap">
                {t("closing.physicalCount")}
              </span>
              <ReconciliationStatusBadge statusInfo={reconStatus} />
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <span className="text-sm text-slate-600">{t("closing.countedPhysicalCash")}</span>
              <span
                className={`text-base font-bold tabular-nums whitespace-nowrap ${
                  hasCounted ? "text-slate-900" : "text-slate-600"
                }`}
              >
                {hasCounted ? formatMoney(closing.counted_cash) : t("closing.notCounted")}
              </span>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 pt-2.5 border-t border-slate-200/80">
              <span className="text-sm font-medium text-slate-700">{t("closing.difference")}</span>
              <span
                className={`text-lg font-bold tabular-nums whitespace-nowrap ${
                  isShortfall
                    ? "text-red-600"
                    : isOverage
                      ? "text-amber-800"
                      : "text-slate-900"
                }`}
              >
                {closing.difference !== null
                  ? formatMoney(closing.difference, { signed: true })
                  : "—"}
              </span>
            </div>
          </div>

          <div className="space-y-2.5">
            {isNegativeExpected && (
              <div
                role="note"
                className="rounded-xl bg-amber-50/90 border border-amber-200/80 px-3.5 py-2.5 text-xs text-amber-950 flex items-start gap-2"
              >
                <Info className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{t("closing.negativeExpectedNote")}</span>
              </div>
            )}

            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                noticeClasses[action.stateKey] || noticeClasses.open_no_count
              }`}
            >
              <Info className="h-4 w-4 shrink-0 mt-0.5 opacity-80" aria-hidden="true" />
              <span>{action.message}</span>
            </div>

            <Link
              to="/closing"
              className={`w-full rounded-xl px-4 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors duration-150 ${ctaClasses}`}
            >
              <span>{action.primaryLabel}</span>
              <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </div>

      {/* Non-blocking Historical Opening-Balance Advisory */}
      {mismatchAdvisory && (
        <div
          role="note"
          className="rounded-xl bg-amber-50/90 border border-amber-200/90 px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5"
        >
          <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">{mismatchAdvisory.title}</p>
            <p className="mt-0.5 text-amber-900">{mismatchAdvisory.message}</p>
          </div>
        </div>
      )}
    </section>
  );
}

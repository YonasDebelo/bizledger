import { AlertTriangle, RefreshCw } from "lucide-react";
import { useI18n } from "../../context/I18nContext";
import { getAttemptClassificationLabel } from "../../utils/transactionSubmission";

export default function UnresolvedTransactionBanner({
  attempt,
  onRefresh,
  onReviewAndRetry,
  onDismiss,
  refreshLabel,
}) {
  const { t, formatDate, formatMoney } = useI18n();
  if (!attempt) return null;

  const label = attempt.isCredit
    ? t("transactions.classificationCreditSale").toLowerCase()
    : getAttemptClassificationLabel(attempt.snapshot).toLowerCase();

  return (
    <div
      role="alert"
      className="rounded-2xl bg-amber-50 border border-amber-300 px-4 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
    >
      <div className="flex items-start gap-2.5 text-sm text-amber-950">
        <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <p className="font-semibold">
            {t("recovery.pendingTitle", {
              label,
              amount: formatMoney(attempt.snapshot.amount),
              description: attempt.snapshot.description,
            })}
          </p>
          <p className="text-xs text-amber-900 mt-0.5">
            {t("recovery.pendingBody", {
              date: formatDate(attempt.snapshot.business_date),
            })}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/50 px-3 py-1.5 text-xs font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{refreshLabel || t("common.refresh")}</span>
          </button>
        )}
        <button
          type="button"
          onClick={onReviewAndRetry}
          className="rounded-xl bg-brand-blue hover:bg-brand-blueHover px-3.5 py-1.5 text-xs font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
        >
          {t("recovery.reviewAndRetry")}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-xl border border-amber-300 bg-transparent hover:bg-amber-100/70 px-3 py-1.5 text-xs font-medium text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
        >
          {t("recovery.dismissNotice")}
        </button>
      </div>
    </div>
  );
}

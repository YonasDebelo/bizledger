import { Inbox, Loader2, XCircle } from "lucide-react";
import { useI18n } from "../../context/I18nContext";

export function LoadingState({ message }) {
  const { t } = useI18n();
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-2xl bg-white border border-slate-200 py-16 px-6 flex flex-col items-center justify-center text-center"
    >
      <Loader2 className="h-9 w-9 animate-spin text-brand-blue mb-3" aria-hidden="true" />
      <p className="text-sm font-medium text-slate-600">{message || t("common.loading")}</p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  embedded = false,
}) {
  return (
    <div
      className={
        embedded
          ? "py-12 px-6 flex flex-col items-center justify-center text-center"
          : "rounded-2xl bg-white border border-slate-200/90 py-16 px-6 flex flex-col items-center justify-center text-center"
      }
    >
      <div className="h-11 w-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mb-3">
        <Inbox className="h-6 w-6" aria-hidden="true" />
      </div>
      <h3 className="text-base font-semibold text-slate-900">{title}</h3>
      {description && <p className="mt-1 text-sm text-slate-500 max-w-sm">{description}</p>}
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 rounded-xl border border-brand-blue px-4 py-2 text-sm font-semibold text-brand-blue hover:bg-blue-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function ErrorState({ title, description, onRetry }) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="rounded-2xl bg-white border border-slate-200 py-16 px-6 flex flex-col items-center justify-center text-center"
    >
      <div className="h-11 w-11 rounded-full bg-red-50 text-red-600 flex items-center justify-center mb-3">
        <XCircle className="h-6 w-6" aria-hidden="true" />
      </div>
      <h3 className="text-base font-semibold text-red-700">{title || t("dashboard.loadFailedTitle")}</h3>
      <p className="mt-1 text-sm text-slate-600 max-w-sm">{description || t("errors.generic")}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 rounded-xl bg-brand-blue hover:bg-brand-blueHover px-5 py-2 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors"
        >
          {t("common.retry")}
        </button>
      )}
    </div>
  );
}

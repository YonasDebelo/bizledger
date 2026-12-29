import { useRef } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { useI18n } from "../../context/I18nContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";

export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  loading = false,
  error = "",
  onCancel,
  onConfirm,
}) {
  const { t } = useI18n();
  const containerRef = useRef(null);
  const cancelBtnRef = useRef(null);

  useModalAccessibility({
    isOpen: Boolean(open),
    onClose: onCancel,
    disabled: loading,
    containerRef,
    initialFocusRef: cancelBtnRef,
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-description"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) onCancel?.();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-6 focus:outline-none"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="confirm-dialog-title" className="text-base font-bold text-slate-900">
                {title}
              </h2>
              <p id="confirm-dialog-description" className="mt-1 text-sm text-slate-600">
                {description}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={onCancel}
            disabled={loading}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-700 hover:bg-slate-100 p-1.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700"
          >
            {error}
          </p>
        )}

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="min-h-[42px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className="min-h-[42px] rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 px-4 py-2 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 transition-colors inline-flex items-center gap-2"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{confirmLabel || t("common.delete")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

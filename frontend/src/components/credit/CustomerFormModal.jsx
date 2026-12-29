import { useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { useI18n } from "../../context/I18nContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";

export default function CustomerFormModal({
  open,
  initialCustomer = null,
  onClose,
  onSave,
}) {
  const { t, tError } = useI18n();
  const isEditing = Boolean(initialCustomer);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [serverError, setServerError] = useState("");
  const [saving, setSaving] = useState(false);

  const containerRef = useRef(null);
  const nameInputRef = useRef(null);

  useModalAccessibility({
    isOpen: Boolean(open),
    onClose,
    disabled: saving,
    containerRef,
    initialFocusRef: nameInputRef,
  });

  useEffect(() => {
    if (!open) return;
    setName(initialCustomer?.name || "");
    setPhone(initialCustomer?.phone || "");
    setNotes(initialCustomer?.notes || "");
    setFieldError("");
    setServerError("");
    setSaving(false);
  }, [open, initialCustomer]);

  if (!open) return null;

  async function handleSubmit(event) {
    event.preventDefault();
    setFieldError("");
    setServerError("");
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFieldError(t("validation.customerNameRequired"));
      nameInputRef.current?.focus();
      return;
    }

    setSaving(true);
    try {
      await onSave({
        name: trimmedName,
        phone: phone.trim() || null,
        notes: notes.trim() || null,
      });
      onClose?.();
    } catch (err) {
      setServerError(tError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="customer-form-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose?.();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden focus:outline-none"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <h2 id="customer-form-title" className="text-lg font-bold text-brand-navy">
            {isEditing ? t("credit.editCustomerTitle") : t("credit.addCustomerTitle")}
          </h2>
          <button
            type="button"
            aria-label={t("common.close")}
            disabled={saving}
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:bg-slate-100 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-5 space-y-4">
          <div>
            <label htmlFor="cust-name" className="block text-sm font-medium text-slate-800 mb-1.5">
              {t("credit.customerName")} <span className="text-red-600">*</span>
            </label>
            <input
              ref={nameInputRef}
              id="cust-name"
              type="text"
              maxLength={120}
              disabled={saving}
              aria-invalid={Boolean(fieldError)}
              aria-describedby={fieldError ? "cust-name-error" : undefined}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (fieldError) setFieldError("");
              }}
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                fieldError ? "border-red-500" : "border-slate-300 focus:border-brand-blue"
              }`}
            />
            {fieldError && (
              <p id="cust-name-error" role="alert" className="mt-1 text-xs text-red-600 font-medium">
                {fieldError}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="cust-phone" className="block text-sm font-medium text-slate-800 mb-1.5">
              {t("credit.customerPhone")}
            </label>
            <input
              id="cust-phone"
              type="tel"
              maxLength={40}
              disabled={saving}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+251 9..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
            />
          </div>

          <div>
            <label htmlFor="cust-notes" className="block text-sm font-medium text-slate-800 mb-1.5">
              {t("credit.customerNotes")}
            </label>
            <textarea
              id="cust-notes"
              rows={2}
              maxLength={500}
              disabled={saving}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
            />
          </div>

          {serverError && (
            <p role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">
              {serverError}
            </p>
          )}

          <div className="pt-1 flex items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="min-h-[42px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-5 py-2 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue inline-flex items-center gap-2"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{saving ? t("common.saving") : isEditing ? t("common.saveChanges") : t("common.save")}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

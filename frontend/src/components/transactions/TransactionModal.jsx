import { useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { CURRENCY_CODE, getLocalIsoDate } from "../../utils/formatters";

const CATEGORIES = ["Sales", "Supplies", "Expenses", "Utilities", "Transport", "Other"];
const AMOUNT_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

function getCurrentLocalTimeHHMM() {
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export default function TransactionModal({
  open,
  initialTransaction = null,
  defaultBusinessDate,
  onClose,
  onSave,
}) {
  const isEditing = Boolean(initialTransaction);

  const [form, setForm] = useState({
    type: "income",
    amount: "",
    description: "",
    category: "Sales",
    payment_method: "cash",
    business_date: defaultBusinessDate || getLocalIsoDate(),
    transaction_time: getCurrentLocalTimeHHMM(),
  });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setServerError("");

    if (initialTransaction) {
      setForm({
        type: initialTransaction.type,
        amount: initialTransaction.amount,
        description: initialTransaction.description,
        category: initialTransaction.category || "Sales",
        payment_method: initialTransaction.payment_method,
        business_date: initialTransaction.business_date,
        transaction_time: (initialTransaction.transaction_time || "09:00").slice(0, 5),
      });
    } else {
      setForm({
        type: "income",
        amount: "",
        description: "",
        category: "Sales",
        payment_method: "cash",
        business_date: defaultBusinessDate || getLocalIsoDate(),
        transaction_time: getCurrentLocalTimeHHMM(),
      });
    }
  }, [open, initialTransaction, defaultBusinessDate]);

  if (!open) return null;

  function handleTypeChange(nextType) {
    setForm((prev) => {
      const autoCategory =
        !isEditing && prev.type !== nextType
          ? nextType === "income"
            ? "Sales"
            : "Supplies"
          : prev.category;
      return { ...prev, type: nextType, category: autoCategory };
    });
  }

  function validate() {
    const nextErrors = {};
    const trimmedAmount = form.amount.trim();
    if (!AMOUNT_REGEX.test(trimmedAmount) || Number(trimmedAmount) <= 0) {
      nextErrors.amount = "Enter a valid positive amount (up to 2 decimal places).";
    }
    if (!form.description.trim()) {
      nextErrors.description = "Please enter a description.";
    }
    if (!form.business_date) {
      nextErrors.business_date = "Please choose a business date.";
    }
    if (!form.transaction_time) {
      nextErrors.transaction_time = "Please enter a time.";
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setServerError("");
    if (!validate()) return;

    setSaving(true);
    try {
      await onSave({
        type: form.type,
        amount: form.amount.trim(),
        description: form.description.trim(),
        category: form.category,
        payment_method: form.payment_method,
        business_date: form.business_date,
        transaction_time: form.transaction_time,
      });
      onClose();
    } catch (err) {
      setServerError(err.message || "Unable to save transaction. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  function getDrawerHint() {
    if (form.payment_method !== "cash") {
      return "Digital payments are recorded in your ledger and do not impact physical cash in your drawer.";
    }
    return form.type === "income"
      ? "Cash in your drawer should go up by this amount."
      : "Cash in your drawer should go down by this amount.";
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-modal-title"
    >
      <div className="w-full max-w-[460px] rounded-2xl bg-white border border-slate-200 shadow-xl p-6 my-auto">
        <div className="flex items-center justify-between mb-5">
          <h2 id="tx-modal-title" className="text-lg font-bold text-slate-900">
            {isEditing ? "Edit transaction" : "Add transaction"}
          </h2>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            disabled={saving}
            className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {/* Segmented Income / Expense Toggle */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleTypeChange("income")}
              className={`rounded-xl py-2.5 px-3 text-sm font-semibold border transition-colors ${
                form.type === "income"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Money in (Income)
            </button>
            <button
              type="button"
              onClick={() => handleTypeChange("expense")}
              className={`rounded-xl py-2.5 px-3 text-sm font-semibold border transition-colors ${
                form.type === "expense"
                  ? "bg-brand-blue border-brand-blue text-white"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              Money out (Expense)
            </button>
          </div>

          <div>
            <label htmlFor="tx-amount" className="block text-sm font-medium text-slate-800 mb-1.5">
              Amount ({CURRENCY_CODE})
            </label>
            <input
              id="tx-amount"
              type="text"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => {
                setForm({ ...form, amount: e.target.value });
                if (errors.amount) setErrors({ ...errors, amount: "" });
              }}
              placeholder="0.00"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                errors.amount
                  ? "border-red-500 focus:border-red-500"
                  : "border-slate-300 focus:border-brand-blue"
              }`}
            />
            {errors.amount && <p className="mt-1 text-xs text-red-600">{errors.amount}</p>}
          </div>

          <div>
            <label htmlFor="tx-description" className="block text-sm font-medium text-slate-800 mb-1.5">
              Description
            </label>
            <input
              id="tx-description"
              type="text"
              maxLength={255}
              value={form.description}
              onChange={(e) => {
                setForm({ ...form, description: e.target.value });
                if (errors.description) setErrors({ ...errors, description: "" });
              }}
              placeholder="e.g. Cash sale - Invoice #1046"
              className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                errors.description
                  ? "border-red-500 focus:border-red-500"
                  : "border-slate-300 focus:border-brand-blue"
              }`}
            />
            {errors.description && (
              <p className="mt-1 text-xs text-red-600">{errors.description}</p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tx-category" className="block text-sm font-medium text-slate-800 mb-1.5">
                Category
              </label>
              <select
                id="tx-category"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tx-method" className="block text-sm font-medium text-slate-800 mb-1.5">
                Payment method
              </label>
              <select
                id="tx-method"
                value={form.payment_method}
                onChange={(e) => setForm({ ...form, payment_method: e.target.value })}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
              >
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="mobile_money">Mobile Money</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="tx-date" className="block text-sm font-medium text-slate-800 mb-1.5">
                Business date
              </label>
              <input
                id="tx-date"
                type="date"
                value={form.business_date}
                onChange={(e) => {
                  setForm({ ...form, business_date: e.target.value });
                  if (errors.business_date) setErrors({ ...errors, business_date: "" });
                }}
                className={`w-full rounded-xl border px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                  errors.business_date
                    ? "border-red-500 focus:border-red-500"
                    : "border-slate-300 focus:border-brand-blue"
                }`}
              />
              {errors.business_date && (
                <p className="mt-1 text-xs text-red-600">{errors.business_date}</p>
              )}
            </div>

            <div>
              <label htmlFor="tx-time" className="block text-sm font-medium text-slate-800 mb-1.5">
                Time
              </label>
              <input
                id="tx-time"
                type="time"
                value={form.transaction_time}
                onChange={(e) => {
                  setForm({ ...form, transaction_time: e.target.value });
                  if (errors.transaction_time) setErrors({ ...errors, transaction_time: "" });
                }}
                className={`w-full rounded-xl border px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                  errors.transaction_time
                    ? "border-red-500 focus:border-red-500"
                    : "border-slate-300 focus:border-brand-blue"
                }`}
              />
              {errors.transaction_time && (
                <p className="mt-1 text-xs text-red-600">{errors.transaction_time}</p>
              )}
            </div>
          </div>

          <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy">
            {getDrawerHint()}
          </div>

          {serverError && (
            <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2 text-xs text-red-700">
              {serverError}
            </p>
          )}

          <div className="pt-2 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 px-5 py-2.5 text-sm font-semibold text-white transition-colors inline-flex items-center gap-2"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{isEditing ? "Save changes" : "Save transaction"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

import { formatCurrency, getLocalIsoDate } from "./formatters.js";
import { ENTRY_KINDS, resolveTransactionClassification } from "./transactionClassification.js";

/**
 * Return local "HH:MM" wall-clock time string for defaulting new transaction forms.
 *
 * @param {Date} [now]
 * @returns {string}
 */
export function getCurrentLocalTimeHHMM(now = new Date()) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    return "09:00";
  }
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/**
 * Return the safe default category for an operating entry mode.
 *
 * @param {"income" | "expense" | string} entryMode
 * @returns {string}
 */
export function getDefaultCategoryForMode(entryMode) {
  return entryMode === "expense" ? "Supplies" : "Sales";
}

/**
 * Build the reset form state after a confirmed "Save & add another" creation.
 * Clears amount and description, resets category to the mode default to avoid
 * accidental mis-categorization, clears movementKind for cash movements so the
 * next drawer action is intentionally chosen, and preserves the active business
 * date, primary entry mode, and visible payment method.
 *
 * @param {object} prevForm
 * @param {string} [fallbackBusinessDate]
 * @param {Date} [now]
 */
export function buildAddAnotherFormState(prevForm, fallbackBusinessDate, now = new Date()) {
  const entryMode =
    prevForm?.entryMode === "expense" || prevForm?.entryMode === "cash_movement"
      ? prevForm.entryMode
      : "income";
  const isMovement = entryMode === "cash_movement";

  return {
    entryMode,
    movementKind: "",
    amount: "",
    description: "",
    category: getDefaultCategoryForMode(entryMode),
    payment_method: isMovement
      ? "cash"
      : prevForm?.payment_method === "card" || prevForm?.payment_method === "mobile_money"
        ? prevForm.payment_method
        : "cash",
    business_date: prevForm?.business_date || fallbackBusinessDate || getLocalIsoDate(now),
    transaction_time: getCurrentLocalTimeHHMM(now),
  };
}

/**
 * Build a concise, human-readable confirmation string after confirmed transaction creation.
 *
 * @param {object | null | undefined} createdTx
 * @returns {string}
 */
export function buildConfirmedCreationNotice(createdTx) {
  if (!createdTx || typeof createdTx !== "object") {
    return "Transaction saved.";
  }
  const cls = resolveTransactionClassification(createdTx);
  const label = cls.isUnknown ? "Entry" : cls.shortLabel;
  const amountText = formatCurrency(createdTx.amount);
  const desc = typeof createdTx.description === "string" ? createdTx.description.trim() : "";
  return desc
    ? `Recorded ${label.toLowerCase()}: ${desc} (${amountText}).`
    : `Recorded ${label.toLowerCase()} (${amountText}).`;
}

/**
 * Determine whether a creation form contains typed user input that warrants Escape/backdrop confirmation.
 *
 * @param {object | null | undefined} form
 * @param {boolean} isEditing
 * @returns {boolean}
 */
export function hasUnsavedEntryDraft(form, isEditing) {
  if (isEditing || !form) return false;
  return Boolean(
    String(form.amount ?? "").trim() ||
      String(form.description ?? "").trim() ||
      (form.entryMode === "cash_movement" && form.movementKind)
  );
}

/**
 * Guard Enter key presses inside the transaction form against accidental submission
 * during IME composition, select dropdown interaction, multiline fields, or non-submit buttons.
 *
 * @param {{
 *   key: string,
 *   isComposing?: boolean,
 *   targetTagName?: string,
 *   targetType?: string,
 * }} eventInfo
 * @returns {boolean} true when Enter should be blocked from submitting the form
 */
export function shouldPreventEnterSubmit({
  key,
  isComposing = false,
  targetTagName = "",
  targetType = "",
}) {
  if (key !== "Enter") return false;
  if (isComposing) return true;
  const tag = String(targetTagName).toUpperCase();
  if (tag === "SELECT" || tag === "TEXTAREA") return true;
  if (tag === "BUTTON" && String(targetType).toLowerCase() !== "submit") return true;
  return false;
}

export { ENTRY_KINDS };

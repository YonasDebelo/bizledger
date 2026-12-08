import { formatBusinessDate, formatCurrency } from "./formatters.js";

/**
 * Return a clear human-readable provenance label for today's opening balance.
 *
 * @param {object | null | undefined} closing
 * @returns {string | null}
 */
export function getOpeningBalanceProvenanceLabel(closing) {
  if (!closing) return null;
  if (closing.opening_cash_status === "carried_forward" && closing.carried_from_date) {
    return `Carried forward from ${formatBusinessDate(closing.carried_from_date)}`;
  }
  if (closing.opening_cash_status === "set") {
    return "Saved opening balance";
  }
  return null;
}

/**
 * Build a non-blocking advisory when a persisted opening balance differs
 * from the most recent prior closed business day's counted cash.
 *
 * @param {object | null | undefined} closing
 * @returns {{ title: string, message: string } | null}
 */
export function getOpeningCashMismatchAdvisory(closing) {
  if (
    !closing ||
    !closing.opening_cash_mismatch ||
    !closing.prior_closed_date ||
    closing.prior_closed_counted_cash === null ||
    closing.prior_closed_counted_cash === undefined
  ) {
    return null;
  }

  const savedOpeningText =
    closing.opening_cash !== null && closing.opening_cash !== undefined
      ? formatCurrency(closing.opening_cash)
      : "Not set";
  const priorDateText = formatBusinessDate(closing.prior_closed_date);
  const priorCountedText = formatCurrency(closing.prior_closed_counted_cash);

  return {
    title: "Opening balance differs from prior closed day",
    message: `This day retains its saved opening balance (${savedOpeningText}), while ${priorDateText} records counted cash of ${priorCountedText}. Review if an adjustment is needed; this advisory does not block editing or closing.`,
  };
}

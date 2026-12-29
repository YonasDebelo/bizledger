import { formatCurrency } from "./formatters.js";

/**
 * Format a percentage change safely, returning null when the baseline does not
 * permit a meaningful percentage (zero, negative, missing records, insufficient history).
 *
 * @param {{ percentage_change?: string | null, unavailable_reason?: string | null } | null} comparison
 * @returns {string | null}
 */
export function formatPercentageChange(comparison) {
  if (!comparison || comparison.unavailable_reason || comparison.percentage_change === null || comparison.percentage_change === undefined) {
    return null;
  }
  const raw = String(comparison.percentage_change).trim();
  if (!raw) return null;
  const isNeg = raw.startsWith("-");
  const abs = raw.replace(/^[+-]/, "");
  const formatted = abs.endsWith(".00") ? abs.slice(0, -3) : abs;
  if (formatted === "0") return "0%";
  return `${isNeg ? "−" : "+"}${formatted}%`;
}

/**
 * Return the i18n key explaining why a percentage comparison is unavailable.
 *
 * @param {string | null | undefined} reason
 * @returns {string | null}
 */
export function getUnavailableReasonKey(reason) {
  switch (reason) {
    case "zero_baseline":
      return "analytics.unavailableZeroBaseline";
    case "negative_baseline":
      return "analytics.unavailableNegativeBaseline";
    case "missing_records":
      return "analytics.unavailableMissingRecords";
    case "insufficient_history":
      return "analytics.unavailableInsufficientHistory";
    default:
      return null;
  }
}

/**
 * Format signed ETB absolute change cleanly (using typographic minus sign).
 *
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function formatSignedMoneyChange(value) {
  if (value === null || value === undefined || value === "") return "—";
  const formatted = formatCurrency(value, { signed: true });
  return formatted.startsWith("-") ? `−${formatted.slice(1)}` : formatted;
}

/**
 * Format an ISO date string into compact MM/DD label for chart axes.
 *
 * @param {string} isoDate
 * @returns {string}
 */
export function formatShortAxisDate(isoDate) {
  if (typeof isoDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return isoDate ?? "";
  }
  const [, month, day] = isoDate.split("-");
  return `${Number(month)}/${Number(day)}`;
}

/**
 * Convert decimal monetary string to a finite non-negative JS number strictly
 * for SVG visual bar-height geometry (never for financial arithmetic or display).
 *
 * @param {string | number | null | undefined} value
 * @returns {number}
 */
export function toChartMagnitude(value) {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || num < 0) return 0;
  return num;
}

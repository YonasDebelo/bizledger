import { CURRENCY_CODE, formatBusinessDate, formatCurrency } from "./formatters.js";

const ZERO_DECIMAL_REGEX = /^[+-]?0+(?:\.0+)?$/;
const NEUTRAL_ZERO_CURRENCY = `${CURRENCY_CODE} 0.00`;

/**
 * Return whether a decimal string or number represents a non-zero monetary amount.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isNonZeroDecimal(value) {
  if (value === null || value === undefined) return false;
  const cleaned = String(value).trim();
  if (!cleaned) return false;
  return !ZERO_DECIMAL_REGEX.test(cleaned);
}

/**
 * Return true if any of the four physical cash movement categories is nonzero.
 * Equal offsetting movements (e.g. +500.00 and -500.00 summing to 0.00) still return true
 * so callers never conceal nonzero cash movements.
 *
 * @param {object | null | undefined} record
 * @returns {boolean}
 */
export function hasAnyNonZeroCashMovement(record) {
  if (!record) return false;
  return [
    record.bank_withdrawals,
    record.owner_contributions,
    record.bank_deposits,
    record.owner_withdrawals,
  ].some(isNonZeroDecimal);
}

/**
 * Format an inflow/outflow equation term with explicit arithmetic prefix (+ or −)
 * for nonzero amounts and neutral "ETB 0.00" when the formatted amount is zero.
 *
 * @param {string | number | null | undefined} value
 * @param {"in" | "out"} direction
 * @returns {string}
 */
export function formatEquationTerm(value, direction) {
  const formatted = formatCurrency(value);
  const absFormatted = formatted.replace(/^[+-]/, "");
  if (absFormatted === NEUTRAL_ZERO_CURRENCY) {
    return absFormatted;
  }
  return direction === "in" ? `+${absFormatted}` : `−${absFormatted}`;
}

/**
 * Format a signed net equation amount (such as net cash movements) using explicit
 * + or − for nonzero values and neutral "ETB 0.00" when zero.
 *
 * @param {string | number | null | undefined} value
 * @returns {string}
 */
export function formatSignedEquationValue(value) {
  const formatted = formatCurrency(value, { signed: true });
  return formatted.startsWith("-") ? `−${formatted.slice(1)}` : formatted;
}

/**
 * Return the authoritative business-day lifecycle status ("Open" or "Closed").
 *
 * @param {object | null | undefined} closing
 * @returns {{ status: "open" | "closed", label: "Open" | "Closed" }}
 */
export function getBusinessDayStatusInfo(closing) {
  if (closing?.status === "closed") {
    return { status: "closed", label: "Closed" };
  }
  return { status: "open", label: "Open" };
}

/**
 * Return the authoritative reconciliation status distinct from business-day lifecycle.
 *
 * @param {object | null | undefined} closing
 * @returns {{
 *   key: "opening_required" | "not_counted" | "balanced" | "shortfall" | "overage",
 *   label: "Opening cash required" | "Not counted" | "Balanced" | "Shortfall" | "Overage",
 *   tone: "blue" | "amber" | "slate" | "red" | "emerald",
 * }}
 */
export function getReconciliationStatusInfo(closing) {
  if (!closing || closing.opening_cash === null || closing.opening_cash === undefined) {
    return {
      key: "opening_required",
      label: "Opening cash required",
      tone: closing?.opening_cash_status === "previous_day_open" ? "amber" : "blue",
    };
  }
  if (closing.counted_cash === null || closing.counted_cash === undefined) {
    return {
      key: "not_counted",
      label: "Not counted",
      tone: "slate",
    };
  }
  if (closing.difference_status === "shortfall") {
    return {
      key: "shortfall",
      label: "Shortfall",
      tone: "red",
    };
  }
  if (closing.difference_status === "overage") {
    return {
      key: "overage",
      label: "Overage",
      tone: "amber",
    };
  }
  return {
    key: "balanced",
    label: "Balanced",
    tone: "emerald",
  };
}

/**
 * Return contextual guidance and navigation action for the Dashboard reconciliation workspace
 * based on the current business-day state.
 *
 * @param {object | null | undefined} closing
 * @returns {{
 *   stateKey: "closed" | "previous_day_open" | "no_opening" | "shortfall" | "overage" | "open_no_count" | "ready_to_close",
 *   message: string,
 *   primaryLabel: string,
 *   ctaVariant: "primary" | "secondary" | "warning",
 * }}
 */
export function getDashboardClosingAction(closing) {
  if (!closing) {
    return {
      stateKey: "no_opening",
      message: "Set opening cash in Daily closing to track expected drawer cash.",
      primaryLabel: "Set opening cash",
      ctaVariant: "primary",
    };
  }

  if (closing.status === "closed") {
    return {
      stateKey: "closed",
      message: `${formatBusinessDate(closing.business_date)} is closed. Transactions and closing snapshot are locked.`,
      primaryLabel: "View closing summary",
      ctaVariant: "secondary",
    };
  }

  if (closing.opening_cash_status === "previous_day_open") {
    const prevDateText = closing.previous_open_date
      ? formatBusinessDate(closing.previous_open_date)
      : "the previous day";
    return {
      stateKey: "previous_day_open",
      message: `Previous business day (${prevDateText}) is still open. Close it first or enter opening cash manually.`,
      primaryLabel: "Set opening cash",
      ctaVariant: "primary",
    };
  }

  if (closing.opening_cash === null || closing.opening_cash === undefined) {
    return {
      stateKey: "no_opening",
      message: "Enter opening cash in Daily closing to calculate expected drawer cash.",
      primaryLabel: "Set opening cash",
      ctaVariant: "primary",
    };
  }

  if (closing.difference_status === "shortfall") {
    return {
      stateKey: "shortfall",
      message:
        "Counted cash is below expected drawer cash. Recount the drawer or review cash entries for this business day before closing.",
      primaryLabel: "Review shortfall",
      ctaVariant: "warning",
    };
  }

  if (closing.difference_status === "overage") {
    return {
      stateKey: "overage",
      message:
        "Counted cash is above expected drawer cash. Recount the drawer or review cash entries for this business day before closing.",
      primaryLabel: "Review overage",
      ctaVariant: "warning",
    };
  }

  if (closing.counted_cash === null || closing.counted_cash === undefined) {
    return {
      stateKey: "open_no_count",
      message: "Count physical cash in the drawer when you are ready to reconcile and close.",
      primaryLabel: "Enter cash count",
      ctaVariant: "primary",
    };
  }

  return {
    stateKey: "ready_to_close",
    message:
      "Counted cash draft is saved. Continue to Daily closing to review and confirm closing.",
    primaryLabel: "Continue to Daily closing",
    ctaVariant: "primary",
  };
}

/**
 * Guard async Dashboard responses against outdated sequence numbers or mismatched dates.
 *
 * @param {{
 *   requestSeq: number,
 *   currentSeq: number,
 *   requestedDate: string,
 *   currentDate: string,
 *   summaryData?: object | null,
 *   closingData?: object | null,
 * }} params
 * @returns {boolean}
 */
export function isMatchingDashboardPayload({
  requestSeq,
  currentSeq,
  requestedDate,
  currentDate,
  summaryData,
  closingData,
}) {
  if (requestSeq !== currentSeq || requestedDate !== currentDate) {
    return false;
  }
  if (!summaryData || summaryData.business_date !== requestedDate) {
    return false;
  }
  if (!closingData || closingData.business_date !== requestedDate) {
    return false;
  }
  return true;
}

/**
 * Synchronously resolve render-time dashboard state so previous-date figures and
 * errors are immediately hidden on the first render after switching business dates.
 *
 * @param {{
 *   businessDate: string,
 *   settledBusinessDate: string,
 *   summary: object | null | undefined,
 *   closing: object | null | undefined,
 *   loading: boolean,
 *   error: string,
 * }} params
 */
export function resolveRenderDashboardState({
  businessDate,
  settledBusinessDate,
  summary,
  closing,
  loading,
  error,
}) {
  const isDateTransitioning = settledBusinessDate !== businessDate;
  const dateMatchesActive =
    !isDateTransitioning &&
    summary?.business_date === businessDate &&
    closing?.business_date === businessDate;
  const activeSummary = dateMatchesActive ? summary : null;
  const activeClosing = dateMatchesActive ? closing : null;
  const activeError = isDateTransitioning ? "" : error;
  const activeLoading = Boolean(
    isDateTransitioning || loading || (!activeError && !dateMatchesActive)
  );

  return {
    isDateTransitioning,
    summary: activeSummary,
    closing: activeClosing,
    loading: activeLoading,
    error: activeError,
  };
}

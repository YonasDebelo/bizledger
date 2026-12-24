const NON_NEGATIVE_MONEY_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;
const SIGNED_MONEY_REGEX = /^(-)?(\d{1,12})(?:\.(\d{1,2}))?$/;

function toNonNegativeMinorUnits(decimalStr) {
  const cleaned = String(decimalStr ?? "").trim();
  if (!NON_NEGATIVE_MONEY_REGEX.test(cleaned)) {
    return null;
  }
  const [intPart, fracPart = ""] = cleaned.split(".");
  return BigInt(`${intPart}${fracPart.padEnd(2, "0")}`);
}

function toSignedMinorUnits(decimalStr) {
  const cleaned = String(decimalStr ?? "").trim();
  const match = cleaned.match(SIGNED_MONEY_REGEX);
  if (!match) {
    return null;
  }
  const sign = match[1] ? -1n : 1n;
  const intPart = match[2];
  const fracPart = (match[3] ?? "").padEnd(2, "0");
  return sign * BigInt(`${intPart}${fracPart}`);
}

function formatMinorUnits(minor) {
  if (minor === 0n) {
    return "0.00";
  }
  const sign = minor < 0n ? "-" : "";
  const absStr = (minor < 0n ? -minor : minor).toString().padStart(3, "0");
  return `${sign}${absStr.slice(0, -2)}.${absStr.slice(-2)}`;
}

/**
 * Compute an exact minor-unit preview of expected physical cash:
 * opening_cash + cash_income - cash_expenses.
 *
 * @param {string | null | undefined} openingInput
 * @param {string | null | undefined} cashIncomeStr
 * @param {string | null | undefined} cashExpensesStr
 * @returns {string | null}
 */
export function computeExpectedCashPreview(openingInput, cashIncomeStr, cashExpensesStr) {
  const openingMinor = toNonNegativeMinorUnits(openingInput);
  const incomeMinor = toSignedMinorUnits(cashIncomeStr);
  const expensesMinor = toSignedMinorUnits(cashExpensesStr);
  if (openingMinor === null || incomeMinor === null || expensesMinor === null) {
    return null;
  }
  return formatMinorUnits(openingMinor + incomeMinor - expensesMinor);
}

/**
 * Compute an exact minor-unit preview of (counted_cash - expected_cash) while typing.
 * Authoritative values are always recomputed and persisted by the backend.
 *
 * @param {string} countedInput
 * @param {string | null | undefined} expectedCashStr
 * @returns {{ difference: string, status: "balanced" | "overage" | "shortfall" } | null}
 */
export function computeDifferencePreview(countedInput, expectedCashStr) {
  if (expectedCashStr === null || expectedCashStr === undefined || expectedCashStr === "") {
    return null;
  }
  const countedMinor = toNonNegativeMinorUnits(countedInput);
  const expectedMinor = toSignedMinorUnits(expectedCashStr);
  if (countedMinor === null || expectedMinor === null) {
    return null;
  }

  const diffMinor = countedMinor - expectedMinor;
  if (diffMinor === 0n) {
    return { difference: "0.00", status: "balanced" };
  }

  return {
    difference: formatMinorUnits(diffMinor),
    status: diffMinor > 0n ? "overage" : "shortfall",
  };
}

/**
 * Compute the Daily Closing live preview (expected cash, difference, and status)
 * using the valid opening cash currently in effect or being submitted, without
 * falling back to stale prior values when input is incomplete or invalid.
 *
 * @param {{
 *   isClosed: boolean,
 *   closing: object | null | undefined,
 *   editingOpening: boolean,
 *   openingInput: string,
 *   countedInput: string,
 * }} params
 * @returns {{
 *   expectedCash: string | null,
 *   difference: string | null,
 *   differenceStatus: "balanced" | "overage" | "shortfall" | null,
 * }}
 */
export function computeClosingPreview({
  isClosed,
  closing,
  editingOpening,
  openingInput,
  countedInput,
}) {
  if (!closing) {
    return { expectedCash: null, difference: null, differenceStatus: null };
  }

  if (isClosed) {
    return {
      expectedCash: closing.expected_cash ?? null,
      difference: closing.difference ?? null,
      differenceStatus: closing.difference_status ?? null,
    };
  }

  const activeOpeningInput =
    editingOpening || closing.opening_cash === null ? openingInput : closing.opening_cash;

  const expectedCash = computeExpectedCashPreview(
    activeOpeningInput,
    closing.cash_income,
    closing.cash_expenses
  );
  const diffPreview =
    expectedCash !== null ? computeDifferencePreview(countedInput, expectedCash) : null;

  return {
    expectedCash,
    difference: diffPreview ? diffPreview.difference : null,
    differenceStatus: diffPreview ? diffPreview.status : null,
  };
}

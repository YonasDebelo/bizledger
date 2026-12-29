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
 * Compute authoritative net physical cash movements using exact BigInt minor units
 * from individual component totals (or fallback to net_cash_movements if components absent).
 * Never double-counts net_cash_movements with individual movement fields.
 *
 * net_cash_movements = bank_withdrawals + owner_contributions - bank_deposits - owner_withdrawals
 *
 * @param {object | null | undefined} closing
 * @returns {string | null}
 */
export function computeNetCashMovementsPreview(closing) {
  if (!closing) return "0.00";
  const hasIndividualFields =
    closing.bank_withdrawals !== undefined ||
    closing.owner_contributions !== undefined ||
    closing.bank_deposits !== undefined ||
    closing.owner_withdrawals !== undefined;

  if (hasIndividualFields) {
    const bw = toSignedMinorUnits(closing.bank_withdrawals ?? "0.00");
    const oc = toSignedMinorUnits(closing.owner_contributions ?? "0.00");
    const bd = toSignedMinorUnits(closing.bank_deposits ?? "0.00");
    const ow = toSignedMinorUnits(closing.owner_withdrawals ?? "0.00");
    if (bw === null || oc === null || bd === null || ow === null) {
      return null;
    }
    return formatMinorUnits(bw + oc - bd - ow);
  }

  if (closing.net_cash_movements !== undefined && closing.net_cash_movements !== null) {
    const parsed = toSignedMinorUnits(closing.net_cash_movements);
    return parsed === null ? null : formatMinorUnits(parsed);
  }

  return "0.00";
}

/**
 * Compute an exact minor-unit preview of expected physical cash:
 * opening_cash + cash_income - cash_expenses + net_cash_movements.
 *
 * @param {string | null | undefined} openingInput
 * @param {string | null | undefined} cashIncomeStr
 * @param {string | null | undefined} cashExpensesStr
 * @param {string | null | undefined} [netCashMovementsStr="0.00"]
 * @returns {string | null}
 */
export function computeExpectedCashPreview(
  openingInput,
  cashIncomeStr,
  cashExpensesStr,
  netCashMovementsStr = "0.00",
  creditCashInStr = "0.00"
) {
  const openingMinor = toNonNegativeMinorUnits(openingInput);
  const incomeMinor = toSignedMinorUnits(cashIncomeStr);
  const expensesMinor = toSignedMinorUnits(cashExpensesStr);
  const movementMinor = toSignedMinorUnits(netCashMovementsStr ?? "0.00");
  const creditCashMinor = toSignedMinorUnits(creditCashInStr ?? "0.00");
  if (
    openingMinor === null ||
    incomeMinor === null ||
    expensesMinor === null ||
    movementMinor === null ||
    creditCashMinor === null
  ) {
    return null;
  }
  return formatMinorUnits(
    openingMinor + incomeMinor + creditCashMinor - expensesMinor + movementMinor
  );
}

/**
 * Sum physical cash received from customer credit (immediate cash payments + subsequent cash repayments)
 * using exact BigInt minor units.
 *
 * @param {object | null | undefined} closing
 * @returns {string | null}
 */
export function computeCreditCashReceivedPreview(closing) {
  if (!closing) return "0.00";
  const initCash = toSignedMinorUnits(closing.credit_initial_cash ?? "0.00");
  const repayCash = toSignedMinorUnits(closing.credit_repayments_cash ?? "0.00");
  if (initCash === null || repayCash === null) return null;
  return formatMinorUnits(initCash + repayCash);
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

  const netCashMovements = computeNetCashMovementsPreview(closing);
  const creditCashIn = computeCreditCashReceivedPreview(closing);
  const expectedCash =
    netCashMovements !== null && creditCashIn !== null
      ? computeExpectedCashPreview(
          activeOpeningInput,
          closing.cash_income,
          closing.cash_expenses,
          netCashMovements,
          creditCashIn
        )
      : null;

  const diffPreview =
    expectedCash !== null ? computeDifferencePreview(countedInput, expectedCash) : null;

  return {
    expectedCash,
    difference: diffPreview ? diffPreview.difference : null,
    differenceStatus: diffPreview ? diffPreview.status : null,
  };
}

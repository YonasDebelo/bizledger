const MONEY_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

function toMinorUnits(decimalStr) {
  const cleaned = String(decimalStr ?? "").trim();
  if (!MONEY_REGEX.test(cleaned)) {
    return null;
  }
  const [intPart, fracPart = ""] = cleaned.split(".");
  const normalized = `${intPart}${fracPart.padEnd(2, "0")}`;
  return BigInt(normalized);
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
  const countedMinor = toMinorUnits(countedInput);
  const expectedMinor = toMinorUnits(expectedCashStr);
  if (countedMinor === null || expectedMinor === null) {
    return null;
  }

  const diffMinor = countedMinor - expectedMinor;
  if (diffMinor === 0n) {
    return { difference: "0.00", status: "balanced" };
  }

  const sign = diffMinor < 0n ? "-" : "";
  const absStr = (diffMinor < 0n ? -diffMinor : diffMinor).toString().padStart(3, "0");
  const formatted = `${sign}${absStr.slice(0, -2)}.${absStr.slice(-2)}`;
  return {
    difference: formatted,
    status: diffMinor > 0n ? "overage" : "shortfall",
  };
}

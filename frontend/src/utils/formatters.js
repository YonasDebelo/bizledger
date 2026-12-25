export const CURRENCY_CODE = "ETB";

/**
 * Round a non-negative integer + fractional digit string half-up to 2 decimal places
 * without floating-point conversion.
 *
 * @param {string} intRaw
 * @param {string} fracRaw
 * @returns {{ intDigits: string, fracDigits: string }}
 */
function roundDecimalStringHalfUp(intRaw, fracRaw) {
  const normalizedInt = (intRaw || "0").replace(/^0+(?=\d)/, "") || "0";
  if (fracRaw.length <= 2) {
    return {
      intDigits: normalizedInt,
      fracDigits: fracRaw.padEnd(2, "0"),
    };
  }

  const kept = fracRaw.slice(0, 2);
  const nextDigit = Number(fracRaw[2]);
  if (nextDigit < 5) {
    return { intDigits: normalizedInt, fracDigits: kept };
  }

  // Carry +0.01 using BigInt so arbitrarily large strings never lose precision.
  const scaled = BigInt(`${normalizedInt}${kept}`) + 1n;
  const scaledStr = scaled.toString().padStart(3, "0");
  return {
    intDigits: scaledStr.slice(0, -2),
    fracDigits: scaledStr.slice(-2),
  };
}

/**
 * Format a numeric string or number as Ethiopian birr (e.g. "ETB 25,430.00").
 * Parses decimal strings directly so large monetary values never lose precision.
 *
 * @param {string | number | null | undefined} value
 * @param {{ signed?: boolean, fallback?: string }} [options]
 * @returns {string}
 */
export function formatCurrency(value, options = {}) {
  const { signed = false, fallback = `${CURRENCY_CODE} 0.00` } = options;

  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "object") {
    return fallback;
  }

  const raw = String(value).trim();
  if (raw === "") {
    return fallback;
  }

  const match = raw.match(/^([+-])?(?:(\d+)(?:\.(\d+))?|\.(\d+))$/);
  if (!match) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      return fallback;
    }
    return formatCurrency(parsed.toFixed(2), options);
  }

  const signChar = match[1] === "-" ? "-" : "";
  const intRaw = match[2] ?? "0";
  const fracRaw = match[3] ?? match[4] ?? "";
  const { intDigits, fracDigits } = roundDecimalStringHalfUp(intRaw, fracRaw);
  const groupedInt = intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const isZero = intDigits === "0" && fracDigits === "00";

  let prefix = "";
  if (!isZero) {
    if (signChar === "-") {
      prefix = "-";
    } else if (signed) {
      prefix = "+";
    }
  }

  return `${prefix}${CURRENCY_CODE} ${groupedInt}.${fracDigits}`;
}

/**
 * Return today's date in the user's browser local calendar as "YYYY-MM-DD".
 * Avoids UTC offset shifts around midnight.
 */
export function getLocalIsoDate(dateObj = new Date()) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) {
    return "";
  }
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, "0");
  const day = String(dateObj.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Format "YYYY-MM-DD" into "May 20, 2025".
 * Returns the original value unchanged if it is not a valid calendar date.
 *
 * @param {string} isoDate
 * @returns {string}
 */
export function formatBusinessDate(isoDate) {
  if (typeof isoDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return isoDate ?? "";
  }
  const [year, month, day] = isoDate.split("-").map(Number);
  const localDate = new Date(year, month - 1, day);
  if (
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month - 1 ||
    localDate.getDate() !== day
  ) {
    return isoDate;
  }
  return localDate.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Format "HH:MM", "HH:MM:SS", or "HH:MM:SS.ffffff" into "11:32 AM".
 * Returns the original value unchanged if the time is invalid.
 *
 * @param {string} timeStr
 * @returns {string}
 */
export function formatTime12h(timeStr) {
  if (typeof timeStr !== "string") {
    return timeStr ?? "";
  }
  const match = timeStr.match(/^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/);
  if (!match) {
    return timeStr;
  }
  const hour24 = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] !== undefined ? Number(match[3]) : 0;
  if (hour24 < 0 || hour24 > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return timeStr;
  }
  const period = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${String(hour12).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${period}`;
}

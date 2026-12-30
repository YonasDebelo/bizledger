import { en } from "./locales/en.js";
import { am } from "./locales/am.js";
import { om } from "./locales/om.js";

export const DEFAULT_LANGUAGE = "en";
export const LANGUAGE_STORAGE_KEY = "bizledger.language";

export const SUPPORTED_LANGUAGES = Object.freeze([
  { code: "en", label: "English", nativeLabel: "English", htmlLang: "en", locale: "en-US" },
  { code: "am", label: "Amharic", nativeLabel: "አማርኛ", htmlLang: "am", locale: "am-ET" },
  { code: "om", label: "Afaan Oromoo", nativeLabel: "Afaan Oromoo", htmlLang: "om", locale: "om-ET" },
]);

export const TRANSLATIONS = Object.freeze({ en, am, om });

const VALID_CODES = new Set(SUPPORTED_LANGUAGES.map((item) => item.code));

/**
 * Normalize an arbitrary language input into a supported code ("en" | "am" | "om").
 *
 * @param {unknown} raw
 * @returns {"en" | "am" | "om"}
 */
export function normalizeLanguage(raw) {
  if (typeof raw !== "string") return DEFAULT_LANGUAGE;
  const cleaned = raw.trim().toLowerCase().split("-")[0];
  return VALID_CODES.has(cleaned) ? /** @type {"en" | "am" | "om"} */ (cleaned) : DEFAULT_LANGUAGE;
}

/**
 * Safely read the persisted UI language from localStorage (returns "en" when unavailable/invalid).
 *
 * @param {Storage | undefined} [storage]
 * @returns {"en" | "am" | "om"}
 */
export function readStoredLanguage(storage = typeof window !== "undefined" ? window.localStorage : undefined) {
  try {
    if (!storage) return DEFAULT_LANGUAGE;
    const saved = storage.getItem(LANGUAGE_STORAGE_KEY);
    return normalizeLanguage(saved);
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

/**
 * Safely persist the selected UI language to localStorage.
 *
 * @param {string} lang
 * @param {Storage | undefined} [storage]
 */
export function writeStoredLanguage(lang, storage = typeof window !== "undefined" ? window.localStorage : undefined) {
  try {
    if (!storage) return;
    storage.setItem(LANGUAGE_STORAGE_KEY, normalizeLanguage(lang));
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

function getNestedValue(obj, path) {
  if (!obj || typeof obj !== "object" || typeof path !== "string") return undefined;
  const parts = path.split(".");
  let current = obj;
  for (const part of parts) {
    if (current === null || typeof current !== "object" || !(part in current)) {
      return undefined;
    }
    current = current[part];
  }
  return typeof current === "string" ? current : undefined;
}

function interpolate(template, params) {
  if (!params || typeof params !== "object") return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key) => {
    const val = params[key];
    return val === undefined || val === null ? "" : String(val);
  });
}

/**
 * Translate a dot-separated key with English fallback and {{param}} interpolation.
 *
 * @param {string} language
 * @param {string} key
 * @param {Record<string, string | number | null | undefined>} [params]
 * @returns {string}
 */
export function translate(language, key, params) {
  const code = normalizeLanguage(language);
  const langDict = TRANSLATIONS[code];
  let resolved = getNestedValue(langDict, key);
  if (resolved === undefined && code !== DEFAULT_LANGUAGE) {
    resolved = getNestedValue(TRANSLATIONS[DEFAULT_LANGUAGE], key);
  }
  if (resolved === undefined) {
    return key;
  }
  return interpolate(resolved, params);
}

/**
 * Map a structured backend ApiError code or HTTP status to a safe translated message.
 * Never exposes raw backend exception strings to end users.
 *
 * @param {string} language
 * @param {unknown} err
 * @param {string} [fallbackKey="errors.generic"]
 * @returns {string}
 */
export function translateApiError(language, err, fallbackKey = "errors.generic") {
  const code =
    typeof err?.code === "string"
      ? err.code
      : typeof err?.details?.code === "string"
        ? err.details.code
        : null;

  const codeKeyMap = {
    BUSINESS_DAY_CLOSED: "errors.businessDayClosed",
    IDEMPOTENCY_PAYLOAD_MISMATCH: "errors.idempotencyMismatch",
    IDEMPOTENCY_TRANSACTION_DELETED: "errors.idempotencyDeleted",
    LINKED_CREDIT_TRANSACTION: "errors.linkedCreditTransaction",
    REPAYMENT_EXCEEDS_BALANCE: "errors.repaymentExceedsBalance",
    CREDIT_SALE_SETTLED: "errors.creditSaleSettled",
    CREDIT_SALE_VOIDED: "errors.creditSaleVoided",
    CREDIT_SALE_HAS_REPAYMENTS: "errors.creditSaleHasRepayments",
    REPAYMENT_VOIDED: "errors.repaymentVoided",
    AMOUNT_BELOW_REPAYMENTS: "errors.amountBelowRepayments",
    REPAYMENT_BEFORE_SALE_DATE: "errors.repaymentBeforeSaleDate",
    INVALID_DUE_DATE: "errors.invalidDueDate",
    EXPORT_LIMIT_EXCEEDED: "errors.exportLimitExceeded",
    INVALID_DATE_RANGE: "errors.invalidDateRange",
    DEMO_MODE_DISABLED: "errors.demoModeDisabled",
    DEMO_REGISTRATION_DISABLED: "errors.demoRegistrationDisabled",
    DEMO_LOGIN_DISABLED: "errors.demoLoginDisabled",
    DEMO_SESSION_EXPIRED: "errors.demoSessionExpired",
    DEMO_RATE_LIMITED: "errors.demoRateLimited",
    DEMO_CAPACITY_REACHED: "errors.demoCapacityReached",
    DEMO_UNAVAILABLE: "errors.demoUnavailable",
  };

  if (code && codeKeyMap[code]) {
    return translate(language, codeKeyMap[code]);
  }

  const status = typeof err?.status === "number" ? err.status : 0;
  if (status === 401) return translate(language, "errors.unauthorized");
  if (status === 403) return translate(language, "errors.forbidden");
  if (status === 404) return translate(language, "errors.notFound");
  if (status === 429) return translate(language, "errors.rateLimited");
  if (status === 413) return translate(language, "errors.exportLimitExceeded");
  if (status >= 500) return translate(language, "errors.serverError");
  if (status === 0 && err?.name === "TypeError") return translate(language, "errors.networkError");

  return translate(language, fallbackKey);
}

/**
 * Flatten nested translation dictionary into dot-separated keys (used by coverage tests).
 *
 * @param {object} dict
 * @param {string} [prefix=""]
 * @returns {Record<string, string>}
 */
export function flattenTranslationKeys(dict, prefix = "") {
  const out = {};
  if (!dict || typeof dict !== "object") return out;
  for (const [k, v] of Object.entries(dict)) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      Object.assign(out, flattenTranslationKeys(v, fullKey));
    } else if (typeof v === "string") {
      out[fullKey] = v;
    }
  }
  return out;
}

export function getLanguageMeta(code) {
  const norm = normalizeLanguage(code);
  return SUPPORTED_LANGUAGES.find((item) => item.code === norm) || SUPPORTED_LANGUAGES[0];
}

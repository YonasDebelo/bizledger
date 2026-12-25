/**
 * Pure helpers for duplicate-safe transaction creation, secure UUIDv4 key generation,
 * immutable submission snapshots, and error/conflict classification.
 */

import {
  ENTRY_KINDS,
  isValidClassificationPayload,
  resolveTransactionClassification,
} from "./transactionClassification.js";

export const UUIDV4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class SecureRandomUnavailableError extends Error {
  constructor() {
    super("Your browser cannot safely create this transaction right now. Please refresh or use a modern browser.");
    this.name = "SecureRandomUnavailableError";
  }
}

export class InvalidCreationResponseError extends Error {
  constructor() {
    super("We couldn't confirm whether this transaction was saved. Retry safely or check your transactions.");
    this.name = "InvalidCreationResponseError";
    this.status = 0;
    this.isUncertain = true;
  }
}

/**
 * Validate canonical UUIDv4 string format.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidUuidV4(value) {
  return typeof value === "string" && UUIDV4_REGEX.test(value.trim());
}

/**
 * Generate a cryptographically secure UUIDv4 using Web Crypto APIs only.
 * Never falls back to Math.random().
 *
 * @param {Crypto | undefined} [cryptoApi]
 * @returns {string}
 */
export function generateIdempotencyKey(cryptoApi = globalThis.crypto) {
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    const generated = cryptoApi.randomUUID();
    if (isValidUuidV4(generated)) {
      return generated.toLowerCase();
    }
  }

  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }

  throw new SecureRandomUnavailableError();
}

/**
 * Freeze an immutable snapshot of the exact validated transaction creation payload.
 *
 * @param {object} payload
 * @returns {Readonly<object>}
 */
export function createImmutableTransactionSnapshot(payload) {
  return Object.freeze({
    entry_kind: payload.entry_kind || ENTRY_KINDS.OPERATING,
    type: payload.type,
    amount: payload.amount,
    description: payload.description,
    category: payload.category,
    payment_method: payload.payment_method,
    business_date: payload.business_date,
    transaction_time: payload.transaction_time,
  });
}

/**
 * Validate that a POST /api/transactions success body is a usable TransactionResponse object.
 *
 * @param {unknown} data
 * @returns {boolean}
 */
export function isValidCreatedTransactionResponse(data) {
  return isValidClassificationPayload(data);
}

/**
 * Return a customer-readable label prefix for an unresolved attempt snapshot.
 *
 * @param {object | null | undefined} snapshot
 * @returns {string}
 */
export function getAttemptClassificationLabel(snapshot) {
  const cls = resolveTransactionClassification(snapshot);
  return cls.isUnknown ? "Transaction" : cls.shortLabel;
}

export const CONFLICT_CODES = Object.freeze({
  BUSINESS_DAY_CLOSED: "BUSINESS_DAY_CLOSED",
  IDEMPOTENCY_PAYLOAD_MISMATCH: "IDEMPOTENCY_PAYLOAD_MISMATCH",
  IDEMPOTENCY_TRANSACTION_DELETED: "IDEMPOTENCY_TRANSACTION_DELETED",
});

export class SessionChangedError extends Error {
  constructor() {
    super("Your signed-in account changed in another tab. Please review the current account before saving.");
    this.name = "SessionChangedError";
    this.status = 401;
  }
}

/**
 * Classify a transaction creation failure into an actionable UI recovery category.
 * Uses HTTP status and structured API conflict codes without parsing English detail text.
 * Preserves uncertainty if a prior attempt may already have committed.
 *
 * @param {unknown} err
 * @param {boolean} [priorUncertain=false]
 * @returns {{
 *   kind: "uncertain" | "auth" | "conflict" | "validation" | "crypto" | "other",
 *   conflictCode: string | null,
 *   preserveAttempt: boolean,
 *   message: string,
 * }}
 */
export function classifyCreationError(err, priorUncertain = false) {
  if (err instanceof SecureRandomUnavailableError || err?.name === "SecureRandomUnavailableError") {
    return {
      kind: "crypto",
      conflictCode: null,
      preserveAttempt: false,
      message: err.message,
    };
  }

  const status = typeof err?.status === "number" ? err.status : 0;

  if (status === 401 || err instanceof SessionChangedError || err?.name === "SessionChangedError") {
    return {
      kind: "auth",
      conflictCode: null,
      preserveAttempt: false,
      message:
        err instanceof SessionChangedError || err?.name === "SessionChangedError"
          ? err.message
          : "Your session expired. Please sign in again and check your transactions before retrying.",
    };
  }

  if (
    err instanceof InvalidCreationResponseError ||
    err?.isUncertain === true ||
    status === 0 ||
    status >= 500
  ) {
    return {
      kind: "uncertain",
      conflictCode: null,
      preserveAttempt: true,
      message:
        "We couldn't confirm whether this transaction was saved. Retry safely or check your transactions.",
    };
  }

  if (status === 409) {
    const code =
      typeof err?.code === "string"
        ? err.code
        : typeof err?.details?.code === "string"
          ? err.details.code
          : null;

    if (code === CONFLICT_CODES.BUSINESS_DAY_CLOSED) {
      return {
        kind: "conflict",
        conflictCode: code,
        preserveAttempt: false,
        message:
          "This business day is closed. Reopen the business day in Daily closing before adding this transaction.",
      };
    }

    if (code === CONFLICT_CODES.IDEMPOTENCY_TRANSACTION_DELETED) {
      return {
        kind: "conflict",
        conflictCode: code,
        preserveAttempt: false,
        message:
          "That transaction was saved earlier and later deleted. Start a new transaction if you intentionally want to record it again.",
      };
    }

    if (code === CONFLICT_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH) {
      return {
        kind: "conflict",
        conflictCode: code,
        preserveAttempt: priorUncertain,
        message:
          "These transaction details do not match your earlier pending save. Check your transactions or start a new entry.",
      };
    }

    return {
      kind: "conflict",
      conflictCode: code,
      preserveAttempt: priorUncertain,
      message:
        "This transaction couldn't be saved because the business day or ledger changed. Check your transactions before trying again.",
    };
  }

  if (status === 400 || status === 422 || status === 403) {
    if (priorUncertain) {
      return {
        kind: "uncertain",
        conflictCode: null,
        preserveAttempt: true,
        message:
          "We still couldn't confirm whether your earlier transaction was saved. Refresh the page or check your transactions.",
      };
    }
    return {
      kind: "validation",
      conflictCode: null,
      preserveAttempt: false,
      message:
        (typeof err?.message === "string" && err.message.trim()) ||
        "Please check the transaction details and try again.",
    };
  }

  return {
    kind: priorUncertain ? "uncertain" : "other",
    conflictCode: null,
    preserveAttempt: priorUncertain,
    message:
      (typeof err?.message === "string" && err.message.trim()) ||
      "Unable to save transaction. Please try again.",
  };
}

/**
 * Determine whether a pending creation attempt still belongs to the active authenticated account.
 *
 * @param {{ attemptOwnerId: number | string | null, currentOwnerId: number | string | null }} params
 * @returns {boolean}
 */
export function isAttemptOwnedByCurrentUser({ attemptOwnerId, currentOwnerId }) {
  return (
    attemptOwnerId !== null &&
    attemptOwnerId !== undefined &&
    currentOwnerId !== null &&
    currentOwnerId !== undefined &&
    attemptOwnerId === currentOwnerId
  );
}

/**
 * Guard transaction creation against cross-tab session switches before and during submission.
 * Pins the initiating session's CSRF token so the server rejects any late account switch with 403.
 */
export async function executeSessionPinnedCreation({
  requestOwnerId,
  readCsrfToken,
  getMe,
  createTransaction,
  onSessionChanged,
}) {
  const capturedCsrf = readCsrfToken();
  const activeMe = await getMe();
  if (
    !isAttemptOwnedByCurrentUser({
      attemptOwnerId: requestOwnerId,
      currentOwnerId: activeMe?.id ?? null,
    }) ||
    (capturedCsrf && readCsrfToken() !== capturedCsrf)
  ) {
    await onSessionChanged?.();
    throw new SessionChangedError();
  }

  try {
    return await createTransaction({ csrfToken: capturedCsrf || undefined });
  } catch (err) {
    if (err?.status === 403) {
      const postMe = await getMe().catch(() => null);
      if (
        !isAttemptOwnedByCurrentUser({
          attemptOwnerId: requestOwnerId,
          currentOwnerId: postMe?.id ?? null,
        })
      ) {
        await onSessionChanged?.();
        throw new SessionChangedError();
      }
    }
    throw err;
  }
}

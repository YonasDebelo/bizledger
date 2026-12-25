import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/api/client.js";
import {
  CONFLICT_CODES,
  InvalidCreationResponseError,
  SecureRandomUnavailableError,
  SessionChangedError,
  classifyCreationError,
  createImmutableTransactionSnapshot,
  executeSessionPinnedCreation,
  generateIdempotencyKey,
  getAttemptClassificationLabel,
  isAttemptOwnedByCurrentUser,
  isValidCreatedTransactionResponse,
  isValidUuidV4,
} from "../src/utils/transactionSubmission.js";

describe("transactionSubmission helpers", () => {
  it("generates lowercase canonical UUIDv4 via crypto.randomUUID and distinct keys per call", () => {
    const key1 = generateIdempotencyKey(globalThis.crypto);
    const key2 = generateIdempotencyKey(globalThis.crypto);
    assert.equal(isValidUuidV4(key1), true);
    assert.equal(isValidUuidV4(key2), true);
    assert.notEqual(key1, key2);
  });

  it("falls back to crypto.getRandomValues when randomUUID is absent and stamps UUIDv4 bits", () => {
    const fakeCrypto = {
      getRandomValues(arr) {
        arr.fill(0xff);
        return arr;
      },
    };
    const key = generateIdempotencyKey(fakeCrypto);
    assert.equal(isValidUuidV4(key), true);
    assert.equal(key, "ffffffff-ffff-4fff-bfff-ffffffffffff");
  });

  it("fails safely with SecureRandomUnavailableError without Math.random fallback when Web Crypto is missing", () => {
    const originalMathRandom = Math.random;
    let mathRandomCalled = false;
    Math.random = () => {
      mathRandomCalled = true;
      return 0.5;
    };

    try {
      assert.throws(() => generateIdempotencyKey(null), SecureRandomUnavailableError);
      assert.throws(() => generateIdempotencyKey({}), SecureRandomUnavailableError);
      assert.equal(mathRandomCalled, false);
    } finally {
      Math.random = originalMathRandom;
    }
  });

  it("creates frozen immutable payload snapshots preserving entry_kind, exact decimals, date, and time", () => {
    const source = {
      type: "income",
      amount: "5000.00",
      description: "Cash Sale",
      category: "Sales",
      payment_method: "cash",
      business_date: "2026-04-01",
      transaction_time: "09:15:30",
    };
    const snapshot = createImmutableTransactionSnapshot(source);
    assert.equal(Object.isFrozen(snapshot), true);
    assert.deepEqual(snapshot, { entry_kind: "operating", ...source });

    // Mutating original object does not affect frozen snapshot
    source.amount = "9999.99";
    source.business_date = "2026-04-02";
    assert.equal(snapshot.amount, "5000.00");
    assert.equal(snapshot.business_date, "2026-04-01");
    assert.equal(snapshot.transaction_time, "09:15:30");

    const movementSource = {
      entry_kind: "bank_deposit",
      type: "cash_out",
      amount: "1500.50",
      description: "Bank deposit",
      category: "Cash movement",
      payment_method: "cash",
      business_date: "2026-04-01",
      transaction_time: "16:45:00",
    };
    const movementSnapshot = createImmutableTransactionSnapshot(movementSource);
    assert.equal(Object.isFrozen(movementSnapshot), true);
    assert.deepEqual(movementSnapshot, movementSource);
    assert.equal(getAttemptClassificationLabel(movementSnapshot), "Bank deposit");
  });

  it("validates created transaction payloads cleanly including cash movements", () => {
    assert.equal(
      isValidCreatedTransactionResponse({
        id: 12,
        type: "income",
        amount: "5000.00",
        payment_method: "cash",
        business_date: "2026-04-01",
      }),
      true
    );
    assert.equal(
      isValidCreatedTransactionResponse({
        id: 13,
        entry_kind: "owner_withdrawal",
        type: "cash_out",
        amount: "1000.00",
        payment_method: "cash",
        business_date: "2026-04-01",
      }),
      true
    );
    assert.equal(
      isValidCreatedTransactionResponse({
        id: 14,
        entry_kind: "bank_deposit",
        type: "income",
        amount: "1000.00",
        payment_method: "cash",
        business_date: "2026-04-01",
      }),
      false
    );
    assert.equal(isValidCreatedTransactionResponse(null), false);
    assert.equal(isValidCreatedTransactionResponse({ ok: true }), false);
    assert.equal(isValidCreatedTransactionResponse({ id: 12, amount: "10.00" }), false);
  });

  it("classifies network, timeout, 5xx, and invalid 2xx errors as uncertain and retains attempt", () => {
    const networkOut = classifyCreationError(new TypeError("Failed to fetch"), false);
    assert.equal(networkOut.kind, "uncertain");
    assert.equal(networkOut.preserveAttempt, true);

    const serverErrOut = classifyCreationError(new ApiError("Internal Server Error", 502), false);
    assert.equal(serverErrOut.kind, "uncertain");
    assert.equal(serverErrOut.preserveAttempt, true);

    const invalidBodyOut = classifyCreationError(new InvalidCreationResponseError(), false);
    assert.equal(invalidBodyOut.kind, "uncertain");
    assert.equal(invalidBodyOut.preserveAttempt, true);

    // No technical jargon in customer-facing message
    assert.equal(/idempotency|uuid|database/i.test(networkOut.message), false);
  });

  it("classifies 409 conflicts strictly by structured code without English message parsing", () => {
    const closedConflict = classifyCreationError(
      new ApiError("Opaque localized text A", 409, {
        detail: "Opaque localized text A",
        code: CONFLICT_CODES.BUSINESS_DAY_CLOSED,
      }),
      true
    );
    assert.equal(closedConflict.kind, "conflict");
    assert.equal(closedConflict.conflictCode, CONFLICT_CODES.BUSINESS_DAY_CLOSED);
    assert.equal(closedConflict.preserveAttempt, false);
    assert.match(closedConflict.message, /Reopen the business day/i);

    const deletedConflict = classifyCreationError(
      new ApiError("Opaque localized text B", 409, {
        detail: "Opaque localized text B",
        code: CONFLICT_CODES.IDEMPOTENCY_TRANSACTION_DELETED,
      }),
      true
    );
    assert.equal(deletedConflict.kind, "conflict");
    assert.equal(deletedConflict.conflictCode, CONFLICT_CODES.IDEMPOTENCY_TRANSACTION_DELETED);
    assert.equal(deletedConflict.preserveAttempt, false);
    assert.match(deletedConflict.message, /deleted/i);

    const mismatchConflict = classifyCreationError(
      new ApiError("Opaque localized text C", 409, {
        detail: "Opaque localized text C",
        code: CONFLICT_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
      }),
      true
    );
    assert.equal(mismatchConflict.kind, "conflict");
    assert.equal(mismatchConflict.conflictCode, CONFLICT_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH);
    assert.equal(mismatchConflict.preserveAttempt, true);

    const missingCodeConflict = classifyCreationError(new ApiError("Opaque 409", 409), true);
    assert.equal(missingCodeConflict.kind, "conflict");
    assert.equal(missingCodeConflict.conflictCode, null);
    assert.equal(missingCodeConflict.preserveAttempt, true);
    assert.equal(/idempotency|uuid|database/i.test(missingCodeConflict.message), false);
  });

  it("handles 401 auth expiry, SessionChangedError, and preserves prior uncertainty on 400/422/403 retry failures", () => {
    const authOut = classifyCreationError(new ApiError("Not authenticated", 401), true);
    assert.equal(authOut.kind, "auth");
    assert.equal(authOut.preserveAttempt, false);

    const switchedOut = classifyCreationError(new SessionChangedError(), true);
    assert.equal(switchedOut.kind, "auth");
    assert.equal(switchedOut.preserveAttempt, false);

    const freshValidation = classifyCreationError(new ApiError("Amount invalid", 422), false);
    assert.equal(freshValidation.kind, "validation");
    assert.equal(freshValidation.preserveAttempt, false);

    const retryBlocked = classifyCreationError(new ApiError("CSRF invalid", 403), true);
    assert.equal(retryBlocked.kind, "uncertain");
    assert.equal(retryBlocked.preserveAttempt, true);
  });

  it("validates pending attempt ownership against current account on switch or logout", () => {
    assert.equal(isAttemptOwnedByCurrentUser({ attemptOwnerId: 10, currentOwnerId: 10 }), true);
    assert.equal(isAttemptOwnedByCurrentUser({ attemptOwnerId: 10, currentOwnerId: 22 }), false);
    assert.equal(isAttemptOwnedByCurrentUser({ attemptOwnerId: 10, currentOwnerId: null }), false);
    assert.equal(isAttemptOwnedByCurrentUser({ attemptOwnerId: null, currentOwnerId: 10 }), false);
  });

  it("pins User A CSRF token across getMe-to-POST race so User B account switch triggers 403 -> SessionChangedError", async () => {
    let cookieCsrf = "csrf-user-a";
    let currentMe = { id: 1 };
    let sessionChangedCalls = 0;
    const sentCsrfTokens = [];

    await assert.rejects(
      () =>
        executeSessionPinnedCreation({
          requestOwnerId: 1,
          readCsrfToken: () => cookieCsrf,
          getMe: async () => currentMe,
          createTransaction: async ({ csrfToken }) => {
            sentCsrfTokens.push(csrfToken);
            // Simulate Tab 2 switching account to User B during the delay between getMe() and POST
            cookieCsrf = "csrf-user-b";
            currentMe = { id: 2 };
            throw new ApiError("Missing or invalid CSRF token.", 403);
          },
          onSessionChanged: async () => {
            sessionChangedCalls += 1;
          },
        }),
      (err) => err instanceof SessionChangedError
    );

    assert.deepEqual(sentCsrfTokens, ["csrf-user-a"]);
    assert.equal(sessionChangedCalls, 1);

    // Pre-flight mismatch before POST never invokes createTransaction
    let createCalls = 0;
    await assert.rejects(
      () =>
        executeSessionPinnedCreation({
          requestOwnerId: 1,
          readCsrfToken: () => "csrf-user-b",
          getMe: async () => ({ id: 2 }),
          createTransaction: async () => {
            createCalls += 1;
          },
          onSessionChanged: async () => {
            sessionChangedCalls += 1;
          },
        }),
      (err) => err instanceof SessionChangedError
    );
    assert.equal(createCalls, 0);
    assert.equal(sessionChangedCalls, 2);
  });
});

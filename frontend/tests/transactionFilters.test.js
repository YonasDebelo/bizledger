import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TRANSACTION_FILTERS,
  buildTransactionListParams,
  countSecondaryFilters,
  getActiveFilterChips,
  getSecondaryFilterChips,
  isCurrentTransactionListResult,
  isMovementSubtypeApplicable,
  resolveFilterTransition,
  resolveRenderTransactionsState,
} from "../src/utils/transactionFilters.js";

describe("transactionFilters", () => {
  it("clears incompatible digital payment filters when switching to cash movement and informs the user", () => {
    const start = {
      classification: "income",
      movementKind: "all",
      paymentMethod: "mobile_money",
    };
    const result = resolveFilterTransition(start, { classification: "cash_movement" });
    assert.deepEqual(result.filters, {
      classification: "cash_movement",
      movementKind: "all",
      paymentMethod: "all",
    });
    assert.match(result.incompatibilityNotice, /cash-only/i);
  });

  it("retains cash payment filter when switching to cash movement", () => {
    const start = {
      classification: "expense",
      movementKind: "all",
      paymentMethod: "cash",
    };
    const result = resolveFilterTransition(start, { classification: "cash_movement" });
    assert.deepEqual(result.filters, {
      classification: "cash_movement",
      movementKind: "all",
      paymentMethod: "cash",
    });
    assert.equal(result.incompatibilityNotice, "");
  });

  it("promotes classification to cash_movement when selecting a movement subtype and clears digital payment", () => {
    const start = {
      classification: "income",
      movementKind: "all",
      paymentMethod: "digital",
    };
    const result = resolveFilterTransition(start, { movementKind: "bank_deposit" });
    assert.deepEqual(result.filters, {
      classification: "cash_movement",
      movementKind: "bank_deposit",
      paymentMethod: "all",
    });
    assert.match(result.incompatibilityNotice, /cash-only/i);
  });

  it("clears movement subtype when returning to an operating or all classification", () => {
    const start = {
      classification: "cash_movement",
      movementKind: "owner_withdrawal",
      paymentMethod: "cash",
    };
    const result = resolveFilterTransition(start, { classification: "expense" });
    assert.deepEqual(result.filters, {
      classification: "expense",
      movementKind: "all",
      paymentMethod: "cash",
    });
    assert.equal(result.incompatibilityNotice, "");
  });

  it("maps filter state and trimmed search text accurately to backend query params", () => {
    assert.deepEqual(
      buildTransactionListParams({
        businessDate: "2026-04-12",
        debouncedSearch: "  Injera  ",
        filters: {
          classification: "income",
          movementKind: "all",
          paymentMethod: "digital",
        },
        page: 2,
        pageSize: 16,
      }),
      {
        business_date: "2026-04-12",
        page: 2,
        page_size: 16,
        search: "Injera",
        entry_scope: "operating",
        type: "income",
        digital_only: true,
      }
    );

    assert.deepEqual(
      buildTransactionListParams({
        businessDate: "2026-04-12",
        debouncedSearch: "",
        filters: {
          classification: "cash_movement",
          movementKind: "bank_withdrawal",
          paymentMethod: "digital", // defensive guard even if caller passed stale value
        },
        page: 1,
        pageSize: 8,
      }),
      {
        business_date: "2026-04-12",
        page: 1,
        page_size: 8,
        entry_scope: "cash_movement",
        entry_kind: "bank_withdrawal",
      }
    );
  });

  it("counts secondary filters and emits accurate active filter chips", () => {
    assert.equal(countSecondaryFilters(DEFAULT_TRANSACTION_FILTERS), 0);
    assert.equal(
      countSecondaryFilters({
        classification: "income",
        movementKind: "all",
        paymentMethod: "mobile_money",
      }),
      1
    );
    assert.equal(
      countSecondaryFilters({
        classification: "cash_movement",
        movementKind: "owner_contribution",
        paymentMethod: "cash",
      }),
      2
    );

    const chips = getActiveFilterChips({
      search: "  Sugar ",
      filters: {
        classification: "cash_movement",
        movementKind: "owner_contribution",
        paymentMethod: "cash",
      },
    });
    assert.deepEqual(chips, [
      { key: "search", label: "Search", valueLabel: '"Sugar"' },
      { key: "classification", label: "Type", valueLabel: "Cash movements" },
      { key: "movementKind", label: "Subtype", valueLabel: "Owner contribution" },
      { key: "paymentMethod", label: "Payment", valueLabel: "Cash" },
    ]);
  });

  it("guards against stale sequences, switched business dates, and cross-user responses", () => {
    const valid = {
      isMounted: true,
      requestSeq: 4,
      activeSeq: 4,
      requestDate: "2026-04-12",
      activeDate: "2026-04-12",
      attemptOwnerId: 10,
      currentOwnerId: 10,
    };
    assert.equal(isCurrentTransactionListResult(valid), true);
    assert.equal(isCurrentTransactionListResult({ ...valid, requestSeq: 3 }), false);
    assert.equal(
      isCurrentTransactionListResult({ ...valid, requestDate: "2026-04-11" }),
      false
    );
    assert.equal(isCurrentTransactionListResult({ ...valid, attemptOwnerId: 11 }), false);
    assert.equal(isCurrentTransactionListResult({ ...valid, isMounted: false }), false);
  });

  it("hides prior-date items and errors synchronously during business-date transitions", () => {
    const transitioning = resolveRenderTransactionsState({
      businessDate: "2026-04-12",
      settledBusinessDate: "2026-04-11",
      items: [{ id: 99, description: "Old date sale" }],
      total: 12,
      totalPages: 2,
      dayClosed: true,
      loading: false,
      error: "Stale error",
    });

    assert.equal(transitioning.isDateTransitioning, true);
    assert.deepEqual(transitioning.items, []);
    assert.equal(transitioning.total, 0);
    assert.equal(transitioning.totalPages, 1);
    assert.equal(transitioning.dayClosed, false);
    assert.equal(transitioning.loading, true);
    assert.equal(transitioning.error, "");
  });

  it("determines movement subtype applicability and aligns secondary filter chips with badge count", () => {
    assert.equal(isMovementSubtypeApplicable("all"), true);
    assert.equal(isMovementSubtypeApplicable("cash_movement"), true);
    assert.equal(isMovementSubtypeApplicable("income"), false);
    assert.equal(isMovementSubtypeApplicable("expense"), false);

    // Primary classification or search alone yields zero secondary chips and zero badge count
    const incomeOnly = { classification: "income", movementKind: "all", paymentMethod: "all" };
    assert.equal(countSecondaryFilters(incomeOnly), 0);
    assert.deepEqual(getSecondaryFilterChips(incomeOnly), []);

    // Secondary filters match badge count 1-to-1
    const incomeMobile = {
      classification: "income",
      movementKind: "all",
      paymentMethod: "mobile_money",
    };
    assert.equal(countSecondaryFilters(incomeMobile), 1);
    assert.deepEqual(getSecondaryFilterChips(incomeMobile), [
      { key: "paymentMethod", label: "Payment", valueLabel: "Mobile Money" },
    ]);

    const movementCombo = {
      classification: "cash_movement",
      movementKind: "bank_deposit",
      paymentMethod: "cash",
    };
    assert.equal(countSecondaryFilters(movementCombo), 2);
    assert.deepEqual(getSecondaryFilterChips(movementCombo), [
      { key: "movementKind", label: "Subtype", valueLabel: "Bank deposit" },
      { key: "paymentMethod", label: "Payment", valueLabel: "Cash" },
    ]);

    // Switching from cash_movement + subtype to income clears subtype (no hidden filter)
    const afterSwitch = resolveFilterTransition(movementCombo, { classification: "income" });
    assert.equal(afterSwitch.filters.movementKind, "all");
    assert.equal(countSecondaryFilters(afterSwitch.filters), 1);
    assert.equal(getSecondaryFilterChips(afterSwitch.filters).length, 1);
  });
});

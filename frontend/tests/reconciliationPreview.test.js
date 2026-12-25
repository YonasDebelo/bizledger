import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeClosingPreview,
  computeDifferencePreview,
  computeExpectedCashPreview,
  computeNetCashMovementsPreview,
} from "../src/utils/reconciliationPreview.js";

function makeOpenClosing(overrides = {}) {
  return {
    status: "open",
    opening_cash_status: "set",
    opening_cash: "1000.00",
    cash_income: "500.00",
    cash_expenses: "100.00",
    expected_cash: "1400.00",
    counted_cash: null,
    difference: null,
    difference_status: null,
    card_income: "250.00",
    card_expenses: "50.00",
    mobile_money_income: "150.00",
    mobile_money_expenses: "25.00",
    ...overrides,
  };
}

describe("computeExpectedCashPreview", () => {
  it("computes exact expected physical cash from opening cash and cash income/expenses", () => {
    assert.equal(computeExpectedCashPreview("1000.00", "500.00", "100.00"), "1400.00");
    assert.equal(computeExpectedCashPreview("1020", "500.00", "100.00"), "1420.00");
    assert.equal(computeExpectedCashPreview("0", "0.00", "0.00"), "0.00");
    assert.equal(computeExpectedCashPreview("0.10", "0.20", "0.05"), "0.25");
    assert.equal(computeExpectedCashPreview("10.00", "0.00", "25.50"), "-15.50");
  });

  it("returns null for invalid or incomplete opening cash", () => {
    assert.equal(computeExpectedCashPreview("", "500.00", "100.00"), null);
    assert.equal(computeExpectedCashPreview("1020.", "500.00", "100.00"), null);
    assert.equal(computeExpectedCashPreview("-10", "500.00", "100.00"), null);
    assert.equal(computeExpectedCashPreview("12.345", "500.00", "100.00"), null);
    assert.equal(computeExpectedCashPreview("abc", "500.00", "100.00"), null);
  });
});

describe("computeDifferencePreview", () => {
  it("computes exact overage, shortfall, and balanced previews without float drift", () => {
    assert.deepEqual(computeDifferencePreview("18320.00", "18120.00"), {
      difference: "200.00",
      status: "overage",
    });
    assert.deepEqual(computeDifferencePreview("17400", "18120.00"), {
      difference: "-720.00",
      status: "shortfall",
    });
    assert.deepEqual(computeDifferencePreview("18120.00", "18120.00"), {
      difference: "0.00",
      status: "balanced",
    });
    assert.deepEqual(computeDifferencePreview("0.30", "0.10"), {
      difference: "0.20",
      status: "overage",
    });
    assert.deepEqual(computeDifferencePreview("10.00", "-15.50"), {
      difference: "25.50",
      status: "overage",
    });
  });

  it("returns null for missing expected cash or invalid input", () => {
    assert.equal(computeDifferencePreview("100.00", null), null);
    assert.equal(computeDifferencePreview("", "100.00"), null);
    assert.equal(computeDifferencePreview("-10", "100.00"), null);
    assert.equal(computeDifferencePreview("12.345", "100.00"), null);
  });
});

describe("computeClosingPreview", () => {
  it("updates expected cash, difference, and status immediately for unsaved opening cash edits", () => {
    const closing = makeOpenClosing({
      counted_cash: "1400.00",
      difference: "0.00",
      difference_status: "balanced",
    });

    // Initial state: balanced
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing,
        editingOpening: false,
        openingInput: "1000.00",
        countedInput: "1400.00",
      }),
      { expectedCash: "1400.00", difference: "0.00", differenceStatus: "balanced" }
    );

    // Unsaved edit to 1020 -> Expected 1420.00, Difference -20.00, Shortfall
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing,
        editingOpening: true,
        openingInput: "1020",
        countedInput: "1400.00",
      }),
      { expectedCash: "1420.00", difference: "-20.00", differenceStatus: "shortfall" }
    );

    // Unsaved edit to 950 -> Expected 1350.00, Difference 50.00, Overage
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing,
        editingOpening: true,
        openingInput: "950.00",
        countedInput: "1400.00",
      }),
      { expectedCash: "1350.00", difference: "50.00", differenceStatus: "overage" }
    );
  });

  it("reverts to saved opening cash when editingOpening is cancelled", () => {
    const closing = makeOpenClosing({
      counted_cash: "1400.00",
      difference: "0.00",
      difference_status: "balanced",
    });

    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing,
        editingOpening: false,
        openingInput: "1000.00",
        countedInput: "1400.00",
      }),
      { expectedCash: "1400.00", difference: "0.00", differenceStatus: "balanced" }
    );
  });

  it("supports first-day opening cash entry and zero/decimal precision", () => {
    const firstDay = makeOpenClosing({
      opening_cash_status: "first_day",
      opening_cash: null,
      cash_income: "0.20",
      cash_expenses: "0.10",
      expected_cash: null,
    });

    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: firstDay,
        editingOpening: true,
        openingInput: "0.00",
        countedInput: "0.10",
      }),
      { expectedCash: "0.10", difference: "0.00", differenceStatus: "balanced" }
    );

    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: firstDay,
        editingOpening: true,
        openingInput: "0",
        countedInput: "0",
      }),
      { expectedCash: "0.10", difference: "-0.10", differenceStatus: "shortfall" }
    );
  });

  it("never falls back to stale results on invalid or incomplete opening or counted inputs", () => {
    const closingWithSavedDraft = makeOpenClosing({
      counted_cash: "1400.00",
      difference: "0.00",
      difference_status: "balanced",
    });

    for (const badOpening of ["", "   ", "1020.", ".50", "-5", "abc", "10.123"]) {
      assert.deepEqual(
        computeClosingPreview({
          isClosed: false,
          closing: closingWithSavedDraft,
          editingOpening: true,
          openingInput: badOpening,
          countedInput: "1400.00",
        }),
        { expectedCash: null, difference: null, differenceStatus: null }
      );
    }

    for (const badCounted of ["", "   ", "1400.", ".50", "-1", "xyz", "1400.001"]) {
      assert.deepEqual(
        computeClosingPreview({
          isClosed: false,
          closing: closingWithSavedDraft,
          editingOpening: false,
          openingInput: "1000.00",
          countedInput: badCounted,
        }),
        { expectedCash: "1400.00", difference: null, differenceStatus: null }
      );
    }
  });

  it("excludes digital payments from physical cash preview", () => {
    const closing = makeOpenClosing({
      opening_cash: "1000.00",
      cash_income: "500.00",
      cash_expenses: "100.00",
      card_income: "99999.00",
      card_expenses: "44444.00",
      mobile_money_income: "88888.00",
      mobile_money_expenses: "33333.00",
    });

    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing,
        editingOpening: true,
        openingInput: "1020",
        countedInput: "1420.00",
      }),
      { expectedCash: "1420.00", difference: "0.00", differenceStatus: "balanced" }
    );
  });

  it("preserves authoritative closed-day snapshot untouched", () => {
    const closed = makeOpenClosing({
      status: "closed",
      opening_cash: "1020.00",
      expected_cash: "1420.00",
      counted_cash: "1400.00",
      difference: "-20.00",
      difference_status: "shortfall",
    });

    assert.deepEqual(
      computeClosingPreview({
        isClosed: true,
        closing: closed,
        editingOpening: true,
        openingInput: "9999.00",
        countedInput: "9999.00",
      }),
      { expectedCash: "1420.00", difference: "-20.00", differenceStatus: "shortfall" }
    );
  });

  it("matches exact acceptance scenarios A through D with physical cash movements", () => {
    // Scenario A: Opening 1000 + cash sales 10000 - cash expenses 2000 - bank deposit 5000 - owner withdrawal 1000 = 3000
    const scenarioA = makeOpenClosing({
      opening_cash: "1000.00",
      cash_income: "10000.00",
      cash_expenses: "2000.00",
      bank_deposits: "5000.00",
      owner_withdrawals: "1000.00",
      bank_withdrawals: "0.00",
      owner_contributions: "0.00",
      net_cash_movements: "-6000.00",
    });
    assert.equal(computeNetCashMovementsPreview(scenarioA), "-6000.00");
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: scenarioA,
        editingOpening: false,
        openingInput: "1000.00",
        countedInput: "3000.00",
      }),
      { expectedCash: "3000.00", difference: "0.00", differenceStatus: "balanced" }
    );

    // Scenario B: Opening 500 + contribution 2000 + bank withdrawal 1000 - cash expense 500 (mobile money excluded) = 3000
    const scenarioB = makeOpenClosing({
      opening_cash: "500.00",
      cash_income: "0.00",
      cash_expenses: "500.00",
      mobile_money_income: "3000.00",
      bank_withdrawals: "1000.00",
      owner_contributions: "2000.00",
      bank_deposits: "0.00",
      owner_withdrawals: "0.00",
      net_cash_movements: "3000.00",
    });
    assert.equal(computeNetCashMovementsPreview(scenarioB), "3000.00");
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: scenarioB,
        editingOpening: false,
        openingInput: "500.00",
        countedInput: "3000.00",
      }),
      { expectedCash: "3000.00", difference: "0.00", differenceStatus: "balanced" }
    );

    // Scenario C: Offsetting movements (bank deposit 500 + owner contribution 500 -> net 0.00, expected 1000.00)
    const scenarioC = makeOpenClosing({
      opening_cash: "1000.00",
      cash_income: "0.00",
      cash_expenses: "0.00",
      bank_deposits: "500.00",
      owner_contributions: "500.00",
      bank_withdrawals: "0.00",
      owner_withdrawals: "0.00",
      net_cash_movements: "0.00",
    });
    assert.equal(computeNetCashMovementsPreview(scenarioC), "0.00");
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: scenarioC,
        editingOpening: false,
        openingInput: "1000.00",
        countedInput: "1000.00",
      }),
      { expectedCash: "1000.00", difference: "0.00", differenceStatus: "balanced" }
    );

    // Scenario D (original acceptance criteria): Opening 100 - Personal withdrawal 150 = -50.00; Counted 0.00 -> +50.00 overage
    const scenarioDOriginal = makeOpenClosing({
      opening_cash: "100.00",
      cash_income: "0.00",
      cash_expenses: "0.00",
      bank_deposits: "0.00",
      owner_withdrawals: "150.00",
      bank_withdrawals: "0.00",
      owner_contributions: "0.00",
      net_cash_movements: "-150.00",
    });
    assert.equal(computeNetCashMovementsPreview(scenarioDOriginal), "-150.00");
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: scenarioDOriginal,
        editingOpening: false,
        openingInput: "100.00",
        countedInput: "0.00",
      }),
      { expectedCash: "-50.00", difference: "50.00", differenceStatus: "overage" }
    );

    // Additional negative expected cash case: Opening 1000 + 500 - 200 - 1500 = -200.00
    const scenarioD = makeOpenClosing({
      opening_cash: "1000.00",
      cash_income: "500.00",
      cash_expenses: "200.00",
      bank_deposits: "1500.00",
      owner_withdrawals: "0.00",
      bank_withdrawals: "0.00",
      owner_contributions: "0.00",
      net_cash_movements: "-1500.00",
    });
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: scenarioD,
        editingOpening: false,
        openingInput: "1000.00",
        countedInput: "0.00",
      }),
      { expectedCash: "-200.00", difference: "200.00", differenceStatus: "overage" }
    );
  });

  it("updates expected cash live when editing opening cash alongside movements and never double-counts", () => {
    const closingWithStaleAggregate = makeOpenClosing({
      opening_cash: "1000.00",
      cash_income: "500.00",
      cash_expenses: "100.00",
      bank_withdrawals: "250.00",
      bank_deposits: "50.00",
      // Even if a caller passes a mismatched net_cash_movements alongside individual totals,
      // individual components remain authoritative and are never double-counted.
      net_cash_movements: "99999.00",
    });

    assert.equal(computeNetCashMovementsPreview(closingWithStaleAggregate), "200.00");
    assert.deepEqual(
      computeClosingPreview({
        isClosed: false,
        closing: closingWithStaleAggregate,
        editingOpening: true,
        openingInput: "1020",
        countedInput: "1620.00",
      }),
      { expectedCash: "1620.00", difference: "0.00", differenceStatus: "balanced" }
    );
  });
});

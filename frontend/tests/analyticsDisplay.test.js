import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatPercentageChange,
  formatShortAxisDate,
  formatSignedMoneyChange,
  getUnavailableReasonKey,
  toChartMagnitude,
} from "../src/utils/analyticsDisplay.js";

describe("analytics display helpers", () => {
  it("formats eligible positive and negative percentages cleanly", () => {
    assert.equal(formatPercentageChange({ percentage_change: "30.00", unavailable_reason: null }), "+30%");
    assert.equal(formatPercentageChange({ percentage_change: "-20.00", unavailable_reason: null }), "−20%");
    assert.equal(formatPercentageChange({ percentage_change: "12.50", unavailable_reason: null }), "+12.50%");
    assert.equal(formatPercentageChange({ percentage_change: "0.00", unavailable_reason: null }), "0%");
  });

  it("suppresses misleading percentages for zero, negative, missing, or insufficient baselines", () => {
    for (const reason of [
      "zero_baseline",
      "negative_baseline",
      "missing_records",
      "insufficient_history",
    ]) {
      assert.equal(formatPercentageChange({ percentage_change: "999.00", unavailable_reason: reason }), null);
      assert.ok(getUnavailableReasonKey(reason));
    }
  });

  it("formats signed money changes and compact axis dates accurately", () => {
    assert.equal(formatSignedMoneyChange("3000.00"), "+ETB 3,000.00");
    assert.equal(formatSignedMoneyChange("-2000.00"), "−ETB 2,000.00");
    assert.equal(formatSignedMoneyChange("0.00"), "ETB 0.00");
    assert.equal(formatSignedMoneyChange(null), "—");
    assert.equal(formatShortAxisDate("2026-12-29"), "12/29");
    assert.equal(toChartMagnitude("500.25"), 500.25);
    assert.equal(toChartMagnitude("-10"), 0);
  });
});

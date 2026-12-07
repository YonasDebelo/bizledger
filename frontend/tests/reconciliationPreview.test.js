import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeDifferencePreview } from "../src/utils/reconciliationPreview.js";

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
  });

  it("returns null for missing expected cash or invalid input", () => {
    assert.equal(computeDifferencePreview("100.00", null), null);
    assert.equal(computeDifferencePreview("", "100.00"), null);
    assert.equal(computeDifferencePreview("-10", "100.00"), null);
    assert.equal(computeDifferencePreview("12.345", "100.00"), null);
  });
});

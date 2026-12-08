import test from "node:test";
import assert from "node:assert/strict";
import {
  getOpeningBalanceProvenanceLabel,
  getOpeningCashMismatchAdvisory,
} from "../src/utils/closingDisplay.js";

test("getOpeningBalanceProvenanceLabel distinguishes carried forward from saved opening balance", () => {
  assert.equal(getOpeningBalanceProvenanceLabel(null), null);

  assert.equal(
    getOpeningBalanceProvenanceLabel({
      opening_cash_status: "first_day",
      carried_from_date: null,
    }),
    null
  );

  assert.equal(
    getOpeningBalanceProvenanceLabel({
      opening_cash_status: "previous_day_open",
      carried_from_date: null,
    }),
    null
  );

  assert.equal(
    getOpeningBalanceProvenanceLabel({
      opening_cash_status: "carried_forward",
      carried_from_date: "2025-05-20",
    }),
    "Carried forward from May 20, 2025"
  );

  assert.equal(
    getOpeningBalanceProvenanceLabel({
      opening_cash_status: "set",
      carried_from_date: null,
    }),
    "Saved opening balance"
  );
});

test("getOpeningCashMismatchAdvisory returns non-blocking advisory with prior date and both amounts", () => {
  assert.equal(
    getOpeningCashMismatchAdvisory({
      opening_cash: "7200.00",
      opening_cash_mismatch: false,
      prior_closed_date: null,
      prior_closed_counted_cash: null,
    }),
    null
  );

  const advisory = getOpeningCashMismatchAdvisory({
    opening_cash: "7200.00",
    opening_cash_mismatch: true,
    prior_closed_date: "2025-05-20",
    prior_closed_counted_cash: "7500.00",
  });

  assert.ok(advisory);
  assert.equal(advisory.title, "Opening balance differs from prior closed day");
  assert.match(advisory.message, /May 20, 2025/);
  assert.match(advisory.message, /ETB 7,200\.00/);
  assert.match(advisory.message, /ETB 7,500\.00/);
  assert.match(advisory.message, /does not block/i);
});

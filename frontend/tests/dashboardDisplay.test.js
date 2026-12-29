import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatEquationTerm,
  formatSignedEquationValue,
  getBusinessDayStatusInfo,
  getDashboardClosingAction,
  getReconciliationStatusInfo,
  hasAnyNonZeroCashMovement,
  isMatchingDashboardPayload,
  isNonZeroDecimal,
  resolveRenderDashboardState,
} from "../src/utils/dashboardDisplay.js";

describe("dashboardDisplay helpers", () => {
  it("detects nonzero cash movements including equal offsetting entries summing to 0.00", () => {
    assert.equal(isNonZeroDecimal("0.00"), false);
    assert.equal(isNonZeroDecimal("-0.00"), false);
    assert.equal(isNonZeroDecimal("0"), false);
    assert.equal(isNonZeroDecimal(null), false);
    assert.equal(isNonZeroDecimal("500.00"), true);

    assert.equal(
      hasAnyNonZeroCashMovement({
        bank_withdrawals: "0.00",
        owner_contributions: "0.00",
        bank_deposits: "0.00",
        owner_withdrawals: "0.00",
      }),
      false
    );

    // Scenario C: offsetting 500 deposit + 500 contribution must stay discoverable
    assert.equal(
      hasAnyNonZeroCashMovement({
        bank_withdrawals: "0.00",
        owner_contributions: "500.00",
        bank_deposits: "500.00",
        owner_withdrawals: "0.00",
        net_cash_movements: "0.00",
      }),
      true
    );
  });

  it("formats zero equation terms neutrally and preserves signs and precision for nonzero terms", () => {
    assert.equal(formatEquationTerm("10000.00", "in"), "+ETB 10,000.00");
    assert.equal(formatEquationTerm("2000.00", "out"), "−ETB 2,000.00");
    assert.equal(formatEquationTerm("0.00", "in"), "ETB 0.00");
    assert.equal(formatEquationTerm("0.00", "out"), "ETB 0.00");
    assert.equal(formatEquationTerm("0.004", "in"), "ETB 0.00");
    assert.equal(formatEquationTerm("-0.00", "out"), "ETB 0.00");
    assert.equal(formatEquationTerm("99999999.99", "out"), "−ETB 99,999,999.99");

    assert.equal(formatSignedEquationValue("0.00"), "ETB 0.00");
    assert.equal(formatSignedEquationValue("3000.00"), "+ETB 3,000.00");
    assert.equal(formatSignedEquationValue("-150.00"), "−ETB 150.00");
  });

  it("separates business-day status from the five reconciliation statuses", () => {
    assert.deepEqual(getBusinessDayStatusInfo({ status: "open" }), {
      status: "open",
      label: "Open",
    });
    assert.deepEqual(getBusinessDayStatusInfo({ status: "closed" }), {
      status: "closed",
      label: "Closed",
    });

    // 1. Opening cash required (unset and previous_day_open)
    assert.equal(
      getReconciliationStatusInfo({
        status: "open",
        opening_cash: null,
        opening_cash_status: "first_day",
      }).label,
      "Opening cash required"
    );
    assert.equal(
      getReconciliationStatusInfo({
        status: "open",
        opening_cash: null,
        opening_cash_status: "previous_day_open",
      }).label,
      "Opening cash required"
    );

    // 2. Not counted
    assert.equal(
      getReconciliationStatusInfo({
        status: "open",
        opening_cash: "1000.00",
        counted_cash: null,
      }).label,
      "Not counted"
    );

    // 3. Balanced (distinct from Closed business-day status when open!)
    const balancedDraft = {
      status: "open",
      opening_cash: "1000.00",
      counted_cash: "3000.00",
      difference: "0.00",
      difference_status: "balanced",
    };
    assert.equal(getBusinessDayStatusInfo(balancedDraft).label, "Open");
    const balancedInfo = getReconciliationStatusInfo(balancedDraft);
    assert.equal(balancedInfo.label, "Balanced");
    assert.equal(balancedInfo.tone, "emerald");

    // 4. Shortfall
    const shortfallInfo = getReconciliationStatusInfo({
      status: "open",
      opening_cash: "1200.00",
      counted_cash: "3550.00",
      difference: "-50.00",
      difference_status: "shortfall",
    });
    assert.equal(shortfallInfo.label, "Shortfall");
    assert.equal(shortfallInfo.tone, "red");

    // 5. Overage (Scenario E: negative expected cash -50, counted 0 -> +50 overage uses attention amber, not success emerald)
    const overageInfo = getReconciliationStatusInfo({
      status: "open",
      opening_cash: "100.00",
      expected_cash: "-50.00",
      counted_cash: "0.00",
      difference: "50.00",
      difference_status: "overage",
    });
    assert.equal(overageInfo.label, "Overage");
    assert.equal(overageInfo.tone, "amber");
  });

  it("selects accurate, non-time-misleading contextual guidance and navigation labels", () => {
    assert.equal(getDashboardClosingAction(null).stateKey, "no_opening");
    assert.equal(getDashboardClosingAction(null).primaryLabel, "Set opening cash");

    const closed = getDashboardClosingAction({
      status: "closed",
      business_date: "2025-06-01",
      opening_cash: "1000.00",
      counted_cash: "3000.00",
      difference_status: "balanced",
    });
    assert.equal(closed.stateKey, "closed");
    assert.equal(closed.primaryLabel, "View closing summary");

    const prevOpen = getDashboardClosingAction({
      status: "open",
      business_date: "2025-06-02",
      opening_cash: null,
      opening_cash_status: "previous_day_open",
      previous_open_date: "2025-06-01",
    });
    assert.equal(prevOpen.stateKey, "previous_day_open");
    assert.match(prevOpen.message, /Jun 1, 2025/);

    const noOpening = getDashboardClosingAction({
      status: "open",
      business_date: "2025-06-02",
      opening_cash: null,
      opening_cash_status: "unset",
    });
    assert.equal(noOpening.stateKey, "no_opening");
    assert.equal(noOpening.primaryLabel, "Set opening cash");

    const shortfall = getDashboardClosingAction({
      status: "open",
      business_date: "2025-06-02",
      opening_cash: "1000.00",
      counted_cash: "900.00",
      difference_status: "shortfall",
    });
    assert.equal(shortfall.stateKey, "shortfall");
    assert.equal(shortfall.primaryLabel, "Review shortfall");
    assert.doesNotMatch(shortfall.message, /today/i);

    const overage = getDashboardClosingAction({
      status: "open",
      business_date: "2025-06-02",
      opening_cash: "1000.00",
      counted_cash: "1100.00",
      difference_status: "overage",
    });
    assert.equal(overage.stateKey, "overage");
    assert.equal(overage.primaryLabel, "Review overage");
    assert.equal(overage.ctaVariant, "warning");
    assert.doesNotMatch(overage.message, /today/i);

    const openNoCount = getDashboardClosingAction({
      status: "open",
      business_date: "2025-06-02",
      opening_cash: "1000.00",
      counted_cash: null,
    });
    assert.equal(openNoCount.stateKey, "open_no_count");
    assert.equal(openNoCount.primaryLabel, "Enter cash count");

    const ready = getDashboardClosingAction({
      status: "open",
      business_date: "2025-06-02",
      opening_cash: "1000.00",
      counted_cash: "3000.00",
      difference_status: "balanced",
    });
    assert.equal(ready.stateKey, "ready_to_close");
    // Must clearly indicate navigation to Daily closing rather than immediate close
    assert.equal(ready.primaryLabel, "Continue to Daily closing");
    assert.doesNotMatch(ready.message, /today/i);
  });

  it("rejects stale or date-mismatched dashboard payloads and hides prior-date state synchronously", () => {
    assert.equal(
      isMatchingDashboardPayload({
        requestSeq: 2,
        currentSeq: 2,
        requestedDate: "2025-06-02",
        currentDate: "2025-06-02",
        summaryData: { business_date: "2025-06-02" },
        closingData: { business_date: "2025-06-02" },
      }),
      true
    );

    assert.equal(
      isMatchingDashboardPayload({
        requestSeq: 1,
        currentSeq: 2,
        requestedDate: "2025-06-01",
        currentDate: "2025-06-01",
        summaryData: { business_date: "2025-06-01" },
        closingData: { business_date: "2025-06-01" },
      }),
      false
    );

    assert.equal(
      isMatchingDashboardPayload({
        requestSeq: 2,
        currentSeq: 2,
        requestedDate: "2025-06-02",
        currentDate: "2025-06-01",
        summaryData: { business_date: "2025-06-02" },
        closingData: { business_date: "2025-06-02" },
      }),
      false
    );

    assert.equal(
      isMatchingDashboardPayload({
        requestSeq: 2,
        currentSeq: 2,
        requestedDate: "2025-06-02",
        currentDate: "2025-06-02",
        summaryData: { business_date: "2025-06-01" },
        closingData: { business_date: "2025-06-02" },
      }),
      false
    );

    assert.equal(
      isMatchingDashboardPayload({
        requestSeq: 2,
        currentSeq: 2,
        requestedDate: "2025-06-02",
        currentDate: "2025-06-02",
        summaryData: { business_date: "2025-06-02" },
        closingData: { business_date: "2025-06-01" },
      }),
      false
    );

    // Frame-0 synchronous hiding of Date A summary, closing, and error when switching to Date B
    const dateASummary = { business_date: "2026-12-25", total_income: "10000.00" };
    const dateAClosing = { business_date: "2026-12-25", expected_cash: "3000.00" };

    const transitionRender = resolveRenderDashboardState({
      businessDate: "2026-12-24",
      settledBusinessDate: "2026-12-25",
      summary: dateASummary,
      closing: dateAClosing,
      loading: false,
      error: "Date A stale error",
    });
    assert.deepEqual(transitionRender, {
      isDateTransitioning: true,
      summary: null,
      closing: null,
      loading: true,
      error: "",
    });
  });
});

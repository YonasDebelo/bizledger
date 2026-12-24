import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildClosingFormState,
  buildDateResetState,
  buildOpeningSaveState,
  canSubmitClosingMutation,
  isCurrentMutationResult,
  isCurrentReadResult,
  isMatchingBusinessDateResponse,
  resolveRenderClosingState,
} from "../src/utils/closingState.js";
import { computeClosingPreview } from "../src/utils/reconciliationPreview.js";

describe("closingState request-ordering and date-matching guards", () => {
  it("rejects outdated read responses including A -> B -> A rapid switching", () => {
    // Request 1 (date A) started at seq 1, switched to B (seq 2), then back to A (seq 3).
    assert.equal(
      isCurrentReadResult({
        isMounted: true,
        requestSeq: 1,
        activeSeq: 3,
        requestDate: "2026-12-20",
        activeDate: "2026-12-20",
      }),
      false
    );

    // Outdated B response arriving after returning to A is rejected.
    assert.equal(
      isCurrentReadResult({
        isMounted: true,
        requestSeq: 2,
        activeSeq: 3,
        requestDate: "2026-12-21",
        activeDate: "2026-12-20",
      }),
      false
    );

    // Latest request for active date is accepted.
    assert.equal(
      isCurrentReadResult({
        isMounted: true,
        requestSeq: 3,
        activeSeq: 3,
        requestDate: "2026-12-20",
        activeDate: "2026-12-20",
      }),
      true
    );

    // Unmounted component rejects even matching sequence/date.
    assert.equal(
      isCurrentReadResult({
        isMounted: false,
        requestSeq: 3,
        activeSeq: 3,
        requestDate: "2026-12-20",
        activeDate: "2026-12-20",
      }),
      false
    );
  });

  it("rejects stale mutation results when business date changes or component unmounts", () => {
    assert.equal(
      isCurrentMutationResult({
        isMounted: true,
        requestMutationSeq: 1,
        activeMutationSeq: 2,
        requestDate: "2026-12-22",
        activeDate: "2026-12-23",
      }),
      false
    );

    assert.equal(
      isCurrentMutationResult({
        isMounted: false,
        requestMutationSeq: 2,
        activeMutationSeq: 2,
        requestDate: "2026-12-23",
        activeDate: "2026-12-23",
      }),
      false
    );

    assert.equal(
      isCurrentMutationResult({
        isMounted: true,
        requestMutationSeq: 2,
        activeMutationSeq: 2,
        requestDate: "2026-12-23",
        activeDate: "2026-12-23",
      }),
      true
    );
  });

  it("rejects responses whose business_date does not match the requested date", () => {
    assert.equal(isMatchingBusinessDateResponse({ business_date: "2026-12-20" }, "2026-12-20"), true);
    assert.equal(isMatchingBusinessDateResponse({ business_date: "2026-12-21" }, "2026-12-20"), false);
    assert.equal(isMatchingBusinessDateResponse(null, "2026-12-20"), false);
    assert.equal(isMatchingBusinessDateResponse({}, "2026-12-20"), false);
  });

  it("prevents financial submissions until selected date and loaded closing data match", () => {
    const loaded = { business_date: "2026-12-24", status: "open" };
    assert.equal(
      canSubmitClosingMutation({
        loading: false,
        isMutating: false,
        closing: loaded,
        businessDate: "2026-12-24",
      }),
      true
    );
    assert.equal(
      canSubmitClosingMutation({
        loading: true,
        isMutating: false,
        closing: loaded,
        businessDate: "2026-12-24",
      }),
      false
    );
    assert.equal(
      canSubmitClosingMutation({
        loading: false,
        isMutating: true,
        closing: loaded,
        businessDate: "2026-12-24",
      }),
      false
    );
    assert.equal(
      canSubmitClosingMutation({
        loading: false,
        isMutating: false,
        closing: null,
        businessDate: "2026-12-24",
      }),
      false
    );
    assert.equal(
      canSubmitClosingMutation({
        loading: false,
        isMutating: false,
        closing: loaded,
        businessDate: "2026-12-25",
      }),
      false
    );
  });
});

describe("closingState draft preservation and date switching resets", () => {
  it("preserves unsaved counted-cash input when saving opening cash on the same date", () => {
    const updatedAfterOpeningSave = {
      business_date: "2026-12-26",
      status: "open",
      opening_cash: "1020.00",
      cash_income: "500.00",
      cash_expenses: "100.00",
      expected_cash: "1420.00",
      // Even if server has null or an older counted_cash draft (e.g. "1300.00"),
      // saving opening cash alone must preserve the newer unsaved input ("1450").
      counted_cash: "1300.00",
    };

    const nextState = buildOpeningSaveState(updatedAfterOpeningSave, "1450");
    assert.equal(nextState.openingInput, "1020.00");
    assert.equal(nextState.editingOpening, false);
    assert.equal(nextState.countedInput, "1450");

    const preview = computeClosingPreview({
      isClosed: false,
      closing: nextState.closing,
      editingOpening: nextState.editingOpening,
      openingInput: nextState.openingInput,
      countedInput: nextState.countedInput,
    });
    assert.deepEqual(preview, {
      expectedCash: "1420.00",
      difference: "30.00",
      differenceStatus: "overage",
    });
  });

  it("clears prior-day data, unsaved inputs, errors, and modals immediately on date switch", () => {
    const reset = buildDateResetState();
    assert.deepEqual(reset, {
      closing: null,
      openingInput: "",
      editingOpening: false,
      countedInput: "",
      openingError: "",
      countedError: "",
      actionError: "",
      reopenError: "",
      summaryModalOpen: false,
      reopenConfirmOpen: false,
      savingOpening: false,
      savingCount: false,
      closingDay: false,
      reopening: false,
    });
  });

  it("hydrates form state cleanly from authoritative server responses", () => {
    const firstDayState = buildClosingFormState({
      status: "open",
      opening_cash: null,
      counted_cash: null,
    });
    assert.equal(firstDayState.editingOpening, true);
    assert.equal(firstDayState.openingInput, "");
    assert.equal(firstDayState.countedInput, "");

    const openWithDraftState = buildClosingFormState({
      status: "open",
      opening_cash: "1000.00",
      counted_cash: "1400.00",
    });
    assert.equal(openWithDraftState.editingOpening, false);
    assert.equal(openWithDraftState.openingInput, "1000.00");
    assert.equal(openWithDraftState.countedInput, "1400.00");
  });

  it("synchronously hides prior-day data, errors, and modals during render before effects run", () => {
    const priorDayClosing = {
      business_date: "2026-12-20",
      status: "closed",
      opening_cash: "1000.00",
      expected_cash: "1400.00",
      counted_cash: "1400.00",
    };

    // Frame 0 after switching from 2026-12-20 to 2026-12-21 (settledBusinessDate not yet updated)
    const transitionRender = resolveRenderClosingState({
      businessDate: "2026-12-21",
      settledBusinessDate: "2026-12-20",
      closing: priorDayClosing,
      loading: false,
      error: "Prior date error",
      summaryModalOpen: true,
      reopenConfirmOpen: true,
      reopenError: "Prior reopen error",
      isMutating: true,
    });

    assert.deepEqual(transitionRender, {
      isDateTransitioning: true,
      closing: null,
      loading: true,
      error: "",
      summaryModalOpen: false,
      reopenConfirmOpen: false,
      reopenError: "",
      isMutating: false,
    });

    // Even if settledBusinessDate matches, mismatched closing.business_date cannot render
    const mismatchedRender = resolveRenderClosingState({
      businessDate: "2026-12-21",
      settledBusinessDate: "2026-12-21",
      closing: priorDayClosing,
      loading: false,
      error: "",
      summaryModalOpen: true,
      reopenConfirmOpen: true,
      reopenError: "Stale reopen error",
      isMutating: false,
    });

    assert.deepEqual(mismatchedRender, {
      isDateTransitioning: false,
      closing: null,
      loading: true,
      error: "",
      summaryModalOpen: false,
      reopenConfirmOpen: false,
      reopenError: "",
      isMutating: false,
    });

    // Matching settled state renders normally
    const settledRender = resolveRenderClosingState({
      businessDate: "2026-12-20",
      settledBusinessDate: "2026-12-20",
      closing: priorDayClosing,
      loading: false,
      error: "",
      summaryModalOpen: true,
      reopenConfirmOpen: false,
      reopenError: "",
      isMutating: true,
    });

    assert.deepEqual(settledRender, {
      isDateTransitioning: false,
      closing: priorDayClosing,
      loading: false,
      error: "",
      summaryModalOpen: true,
      reopenConfirmOpen: false,
      reopenError: "",
      isMutating: true,
    });
  });
});

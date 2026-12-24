/**
 * Pure state-transition and async-request-safety helpers for DailyClosingPage.
 * Kept framework-free so request ordering, date matching, and draft preservation
 * can be deterministically unit tested.
 */

/**
 * Verify that an API response matches the expected business date before applying it.
 *
 * @param {unknown} response
 * @param {string} expectedBusinessDate
 * @returns {boolean}
 */
export function isMatchingBusinessDateResponse(response, expectedBusinessDate) {
  return Boolean(
    response &&
      typeof response === "object" &&
      typeof expectedBusinessDate === "string" &&
      expectedBusinessDate !== "" &&
      response.business_date === expectedBusinessDate
  );
}

/**
 * Determine whether an async read result still belongs to the latest mounted request
 * for the currently selected business date.
 *
 * @param {{
 *   isMounted: boolean,
 *   requestSeq: number,
 *   activeSeq: number,
 *   requestDate: string,
 *   activeDate: string,
 * }} params
 * @returns {boolean}
 */
export function isCurrentReadResult({
  isMounted,
  requestSeq,
  activeSeq,
  requestDate,
  activeDate,
}) {
  return Boolean(isMounted && requestSeq === activeSeq && requestDate === activeDate);
}

/**
 * Determine whether an async mutation result still belongs to the active mutation
 * on the same mounted page and business date.
 *
 * @param {{
 *   isMounted: boolean,
 *   requestMutationSeq: number,
 *   activeMutationSeq: number,
 *   requestDate: string,
 *   activeDate: string,
 * }} params
 * @returns {boolean}
 */
export function isCurrentMutationResult({
  isMounted,
  requestMutationSeq,
  activeMutationSeq,
  requestDate,
  activeDate,
}) {
  return Boolean(
    isMounted &&
      requestMutationSeq === activeMutationSeq &&
      requestDate === activeDate
  );
}

/**
 * Determine whether a financial mutation can be submitted for the active business date.
 * Prevents submissions while loading, while another mutation is in flight, or when
 * loaded closing data is absent or belongs to a different business date.
 *
 * @param {{
 *   loading: boolean,
 *   isMutating: boolean,
 *   closing: object | null | undefined,
 *   businessDate: string,
 * }} params
 * @returns {boolean}
 */
export function canSubmitClosingMutation({ loading, isMutating, closing, businessDate }) {
  return Boolean(
    !loading &&
      !isMutating &&
      closing &&
      typeof businessDate === "string" &&
      businessDate !== "" &&
      closing.business_date === businessDate
  );
}

/**
 * Build full closing form state from a loaded, counted-saved, closed, or reopened response.
 *
 * @param {object} data
 */
export function buildClosingFormState(data) {
  return {
    closing: data,
    openingInput: data.opening_cash ?? "",
    editingOpening: data.status === "open" && data.opening_cash === null,
    countedInput: data.counted_cash ?? "",
    openingError: "",
    countedError: "",
    actionError: "",
  };
}

/**
 * Build state update after saving opening cash alone.
 * Preserves the user's current unsaved counted-cash input for the same business date
 * even if the server holds null or an older counted-cash draft.
 *
 * @param {object} updated
 * @param {string} currentCountedInput
 */
export function buildOpeningSaveState(updated, currentCountedInput) {
  return {
    closing: updated,
    openingInput: updated.opening_cash ?? "",
    editingOpening: updated.status === "open" && updated.opening_cash === null,
    countedInput: currentCountedInput,
    openingError: "",
    actionError: "",
  };
}

/**
 * Build clean state when switching to another business date so prior-day amounts,
 * unsaved inputs, errors, and modals are immediately hidden.
 */
export function buildDateResetState() {
  return {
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
  };
}

/**
 * Synchronously resolve render-time closing state so previous-day data, inputs,
 * errors, summaries, and confirmation dialogs are never rendered under a newly
 * selected business date (even on the first render before effects run).
 *
 * @param {{
 *   businessDate: string,
 *   settledBusinessDate: string,
 *   closing: object | null | undefined,
 *   loading: boolean,
 *   error: string,
 *   summaryModalOpen: boolean,
 *   reopenConfirmOpen: boolean,
 *   reopenError: string,
 *   isMutating: boolean,
 * }} params
 */
export function resolveRenderClosingState({
  businessDate,
  settledBusinessDate,
  closing,
  loading,
  error,
  summaryModalOpen,
  reopenConfirmOpen,
  reopenError,
  isMutating,
}) {
  const isDateTransitioning = settledBusinessDate !== businessDate;
  const hasMatchingClosing =
    !isDateTransitioning && isMatchingBusinessDateResponse(closing, businessDate);
  const activeClosing = hasMatchingClosing ? closing : null;
  const activeError = isDateTransitioning ? "" : error;
  const activeLoading = Boolean(isDateTransitioning || loading || (!activeClosing && !activeError));

  return {
    isDateTransitioning,
    closing: activeClosing,
    loading: activeLoading,
    error: activeError,
    summaryModalOpen: Boolean(activeClosing && summaryModalOpen),
    reopenConfirmOpen: Boolean(activeClosing && reopenConfirmOpen),
    reopenError: activeClosing ? reopenError : "",
    isMutating: Boolean(!isDateTransitioning && isMutating),
  };
}

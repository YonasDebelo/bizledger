import { CASH_MOVEMENT_OPTIONS, isCashMovementKind } from "./transactionClassification.js";

export const DEFAULT_TRANSACTION_FILTERS = Object.freeze({
  classification: "all", // "all" | "income" | "expense" | "cash_movement"
  movementKind: "all", // "all" | "bank_withdrawal" | "owner_contribution" | "bank_deposit" | "owner_withdrawal"
  paymentMethod: "all", // "all" | "cash" | "card" | "mobile_money" | "digital"
});

const PAYMENT_LABELS = Object.freeze({
  cash: "Cash",
  card: "Card",
  mobile_money: "Mobile Money",
  digital: "All digital (Card & Mobile Money)",
});

const MOVEMENT_LABEL_MAP = Object.freeze(
  Object.fromEntries(CASH_MOVEMENT_OPTIONS.map((opt) => [opt.entryKind, opt.shortLabel]))
);

/**
 * Determine whether a payment filter value represents a digital/non-cash channel
 * that is incompatible with physical cash movements.
 *
 * @param {string} paymentMethod
 * @returns {boolean}
 */
export function isDigitalPaymentFilter(paymentMethod) {
  return (
    paymentMethod === "card" ||
    paymentMethod === "mobile_money" ||
    paymentMethod === "digital"
  );
}

/**
 * Determine whether the cash movement subtype filter is logically applicable
 * for the active primary classification.
 *
 * @param {string} classification
 * @returns {boolean}
 */
export function isMovementSubtypeApplicable(classification) {
  return classification === "all" || classification === "cash_movement";
}

/**
 * Compute logically consistent filter state after any user filter change.
 * Ensures cash movements never remain paired with incompatible digital payment filters,
 * and operating classifications never retain a stale cash-movement subtype.
 *
 * @param {typeof DEFAULT_TRANSACTION_FILTERS} prev
 * @param {Partial<typeof DEFAULT_TRANSACTION_FILTERS>} patch
 * @returns {{ filters: typeof DEFAULT_TRANSACTION_FILTERS, incompatibilityNotice: string }}
 */
export function resolveFilterTransition(prev, patch) {
  const current = { ...DEFAULT_TRANSACTION_FILTERS, ...(prev || {}) };
  let next = { ...current, ...(patch || {}) };
  let incompatibilityNotice = "";

  // Selecting a specific movement subtype implies Cash movement classification.
  if (patch && "movementKind" in patch && patch.movementKind !== "all") {
    if (isCashMovementKind(patch.movementKind)) {
      next.classification = "cash_movement";
    } else {
      next.movementKind = "all";
    }
  }

  // Switching away from Cash movement clears any subtype filter.
  if (next.classification !== "cash_movement") {
    next.movementKind = "all";
  }

  // Cash movements are cash-only: clear incompatible digital payment filters visibly.
  if (next.classification === "cash_movement" && isDigitalPaymentFilter(next.paymentMethod)) {
    next.paymentMethod = "all";
    incompatibilityNotice =
      "Cash movements are cash-only; incompatible digital payment filter was cleared.";
  }

  return { filters: next, incompatibilityNotice };
}

/**
 * Build exact GET /api/transactions query parameters matching the backend contract.
 *
 * @param {{
 *   businessDate: string,
 *   debouncedSearch?: string,
 *   filters?: typeof DEFAULT_TRANSACTION_FILTERS,
 *   page?: number,
 *   pageSize?: number,
 * }} params
 */
export function buildTransactionListParams({
  businessDate,
  debouncedSearch = "",
  filters = DEFAULT_TRANSACTION_FILTERS,
  page = 1,
  pageSize = 8,
}) {
  const resolved = { ...DEFAULT_TRANSACTION_FILTERS, ...(filters || {}) };
  const params = {
    business_date: businessDate,
    page,
    page_size: pageSize,
  };

  const trimmedSearch = typeof debouncedSearch === "string" ? debouncedSearch.trim() : "";
  if (trimmedSearch) {
    params.search = trimmedSearch;
  }

  if (resolved.classification === "income" || resolved.classification === "expense") {
    params.entry_scope = "operating";
    params.type = resolved.classification;
  } else if (resolved.classification === "cash_movement") {
    params.entry_scope = "cash_movement";
    if (resolved.movementKind !== "all" && isCashMovementKind(resolved.movementKind)) {
      params.entry_kind = resolved.movementKind;
    }
  } else if (resolved.classification === "credit") {
    params.entry_scope = "credit";
  }

  if (resolved.classification !== "cash_movement") {
    if (resolved.paymentMethod === "digital") {
      params.digital_only = true;
    } else if (
      resolved.paymentMethod === "cash" ||
      resolved.paymentMethod === "card" ||
      resolved.paymentMethod === "mobile_money"
    ) {
      params.payment_method = resolved.paymentMethod;
    }
  } else if (resolved.paymentMethod === "cash") {
    params.payment_method = "cash";
  }

  return params;
}

/**
 * Count active secondary filters (movement subtype and payment method) for badge indicators.
 *
 * @param {typeof DEFAULT_TRANSACTION_FILTERS} filters
 * @returns {number}
 */
export function countSecondaryFilters(filters) {
  if (!filters) return 0;
  let count = 0;
  if (filters.classification === "cash_movement" && filters.movementKind !== "all") {
    count += 1;
  }
  if (filters.paymentMethod !== "all") {
    count += 1;
  }
  return count;
}

/**
 * Return structured removable chips only for collapsible secondary filters
 * (cash movement subtype and payment method), keeping chip counts aligned
 * with the secondary filter badge and avoiding redundant primary control chips.
 *
 * @param {typeof DEFAULT_TRANSACTION_FILTERS} filters
 * @returns {Array<{ key: string, label: string, valueLabel: string }>}
 */
export function getSecondaryFilterChips(filters = DEFAULT_TRANSACTION_FILTERS) {
  const chips = [];
  if (!filters) return chips;
  if (filters.classification === "cash_movement" && filters.movementKind !== "all") {
    chips.push({
      key: "movementKind",
      label: "Subtype",
      valueLabel: MOVEMENT_LABEL_MAP[filters.movementKind] || filters.movementKind,
    });
  }
  if (filters.paymentMethod !== "all") {
    chips.push({
      key: "paymentMethod",
      label: "Payment",
      valueLabel: PAYMENT_LABELS[filters.paymentMethod] || filters.paymentMethod,
    });
  }
  return chips;
}

/**
 * Return structured removable active filter chips for display beneath the toolbar.
 *
 * @param {{ search?: string, filters?: typeof DEFAULT_TRANSACTION_FILTERS }} state
 * @returns {Array<{ key: string, label: string, valueLabel: string }>}
 */
export function getActiveFilterChips({ search = "", filters = DEFAULT_TRANSACTION_FILTERS }) {
  const chips = [];
  const trimmed = typeof search === "string" ? search.trim() : "";
  if (trimmed) {
    chips.push({ key: "search", label: "Search", valueLabel: `"${trimmed}"` });
  }
  if (filters.classification === "income") {
    chips.push({ key: "classification", label: "Type", valueLabel: "Income" });
  } else if (filters.classification === "expense") {
    chips.push({ key: "classification", label: "Type", valueLabel: "Expenses" });
  } else if (filters.classification === "cash_movement") {
    chips.push({ key: "classification", label: "Type", valueLabel: "Cash movements" });
  } else if (filters.classification === "credit") {
    chips.push({ key: "classification", label: "Type", valueLabel: "Credit (Dubé)" });
  }
  if (filters.classification === "cash_movement" && filters.movementKind !== "all") {
    chips.push({
      key: "movementKind",
      label: "Subtype",
      valueLabel: MOVEMENT_LABEL_MAP[filters.movementKind] || filters.movementKind,
    });
  }
  if (filters.paymentMethod !== "all") {
    chips.push({
      key: "paymentMethod",
      label: "Payment",
      valueLabel: PAYMENT_LABELS[filters.paymentMethod] || filters.paymentMethod,
    });
  }
  return chips;
}

/**
 * Guard async transaction-list responses against stale requests, date changes,
 * or cross-user session switches.
 */
export function isCurrentTransactionListResult({
  isMounted,
  requestSeq,
  activeSeq,
  requestDate,
  activeDate,
  attemptOwnerId,
  currentOwnerId,
}) {
  return Boolean(
    isMounted &&
      requestSeq === activeSeq &&
      requestDate === activeDate &&
      attemptOwnerId !== null &&
      attemptOwnerId !== undefined &&
      attemptOwnerId === currentOwnerId
  );
}

/**
 * Synchronously resolve render-time ledger state so prior-date entries, totals,
 * and errors are never displayed under a newly selected business date.
 */
export function resolveRenderTransactionsState({
  businessDate,
  settledBusinessDate,
  items,
  total,
  totalPages,
  dayClosed,
  loading,
  error,
}) {
  const isDateTransitioning = settledBusinessDate !== businessDate;
  return {
    isDateTransitioning,
    items: isDateTransitioning ? [] : items,
    total: isDateTransitioning ? 0 : total,
    totalPages: isDateTransitioning ? 1 : totalPages,
    dayClosed: isDateTransitioning ? false : dayClosed,
    loading: Boolean(isDateTransitioning || loading),
    error: isDateTransitioning ? "" : error,
  };
}

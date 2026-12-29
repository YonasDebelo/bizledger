/**
 * Centralized frontend financial classification rules, labels, directional signs,
 * payload builders, and display metadata for operating transactions and cash movements.
 */

export const ENTRY_KINDS = Object.freeze({
  OPERATING: "operating",
  BANK_DEPOSIT: "bank_deposit",
  BANK_WITHDRAWAL: "bank_withdrawal",
  OWNER_WITHDRAWAL: "owner_withdrawal",
  OWNER_CONTRIBUTION: "owner_contribution",
  CREDIT_SALE: "credit_sale",
  CREDIT_REPAYMENT: "credit_repayment",
});

export const CREDIT_ENTRY_KINDS = Object.freeze([
  ENTRY_KINDS.CREDIT_SALE,
  ENTRY_KINDS.CREDIT_REPAYMENT,
]);

export const CASH_MOVEMENT_KINDS = Object.freeze([
  ENTRY_KINDS.BANK_WITHDRAWAL,
  ENTRY_KINDS.OWNER_CONTRIBUTION,
  ENTRY_KINDS.BANK_DEPOSIT,
  ENTRY_KINDS.OWNER_WITHDRAWAL,
]);

export const CASH_MOVEMENT_OPTIONS = Object.freeze([
  {
    entryKind: ENTRY_KINDS.BANK_WITHDRAWAL,
    group: "in",
    groupLabel: "Money into drawer",
    label: "Withdraw from bank",
    shortLabel: "Bank withdrawal",
    defaultDescription: "Bank withdrawal",
    helper: "Bring cash from your bank into the drawer.",
    derivedType: "cash_in",
    drawerImpact: "in",
    sign: 1,
    signPrefix: "+",
    tone: "movement_in",
  },
  {
    entryKind: ENTRY_KINDS.OWNER_CONTRIBUTION,
    group: "in",
    groupLabel: "Money into drawer",
    label: "Owner contribution",
    shortLabel: "Owner contribution",
    defaultDescription: "Owner contribution",
    helper: "Add your own money to the business.",
    derivedType: "cash_in",
    drawerImpact: "in",
    sign: 1,
    signPrefix: "+",
    tone: "movement_in",
  },
  {
    entryKind: ENTRY_KINDS.BANK_DEPOSIT,
    group: "out",
    groupLabel: "Money out of drawer",
    label: "Deposit into bank",
    shortLabel: "Bank deposit",
    defaultDescription: "Bank deposit",
    helper: "Move cash from your drawer to your bank.",
    derivedType: "cash_out",
    drawerImpact: "out",
    sign: -1,
    signPrefix: "−",
    tone: "movement_out",
  },
  {
    entryKind: ENTRY_KINDS.OWNER_WITHDRAWAL,
    group: "out",
    groupLabel: "Money out of drawer",
    label: "Personal withdrawal",
    shortLabel: "Personal withdrawal",
    defaultDescription: "Personal withdrawal",
    helper: "Take business cash for personal use.",
    derivedType: "cash_out",
    drawerImpact: "out",
    sign: -1,
    signPrefix: "−",
    tone: "movement_out",
  },
]);

const MOVEMENT_BY_KIND = Object.freeze(
  Object.fromEntries(CASH_MOVEMENT_OPTIONS.map((item) => [item.entryKind, item]))
);

const DEFAULT_MOVEMENT_DESCRIPTIONS = new Set(
  CASH_MOVEMENT_OPTIONS.map((item) => item.defaultDescription)
);

/**
 * Return metadata for one of the four cash movement classifications, or null.
 *
 * @param {string | null | undefined} entryKind
 */
export function getMovementOption(entryKind) {
  return entryKind && MOVEMENT_BY_KIND[entryKind] ? MOVEMENT_BY_KIND[entryKind] : null;
}

/**
 * Return whether an entry_kind string is one of the 4 physical cash movement kinds.
 *
 * @param {unknown} entryKind
 * @returns {boolean}
 */
export function isCashMovementKind(entryKind) {
  return typeof entryKind === "string" && Boolean(MOVEMENT_BY_KIND[entryKind]);
}

export function isCreditEntryKind(entryKind) {
  return entryKind === ENTRY_KINDS.CREDIT_SALE || entryKind === ENTRY_KINDS.CREDIT_REPAYMENT;
}

/**
 * Return whether an entry_kind string is valid.
 *
 * @param {unknown} entryKind
 * @returns {boolean}
 */
export function isValidEntryKind(entryKind) {
  return (
    entryKind === ENTRY_KINDS.OPERATING ||
    isCashMovementKind(entryKind) ||
    isCreditEntryKind(entryKind)
  );
}

/**
 * Resolve display and directional metadata for any transaction/entry object.
 * Supports historical responses missing entry_kind when type is strictly "income" or "expense".
 * Never silently casts unknown classifications or cash_in/cash_out as operating income/expense.
 *
 * @param {object | null | undefined} tx
 */
export function resolveTransactionClassification(tx) {
  const rawKind = tx?.entry_kind;
  const rawType = tx?.type;

  // Historical fallback: pre-05B records without entry_kind are operating iff type is income/expense
  const resolvedKind =
    rawKind === undefined || rawKind === null
      ? rawType === "income" || rawType === "expense"
        ? ENTRY_KINDS.OPERATING
        : null
      : rawKind;

  if (resolvedKind === ENTRY_KINDS.CREDIT_SALE && rawType === "income") {
    return {
      isUnknown: false,
      isOperating: true,
      isCashMovement: false,
      isCredit: true,
      entryKind: ENTRY_KINDS.CREDIT_SALE,
      type: "income",
      label: "Credit sale (Dubé)",
      shortLabel: "Credit sale",
      drawerImpact: "none",
      sign: 1,
      signPrefix: "+",
      tone: "credit_sale",
    };
  }

  if (resolvedKind === ENTRY_KINDS.CREDIT_REPAYMENT && rawType === "collection") {
    const isCash = tx?.payment_method === "cash";
    return {
      isUnknown: false,
      isOperating: false,
      isCashMovement: false,
      isCredit: true,
      entryKind: ENTRY_KINDS.CREDIT_REPAYMENT,
      type: "collection",
      label: "Credit repayment",
      shortLabel: "Repayment",
      drawerImpact: isCash ? "in" : "none",
      sign: 1,
      signPrefix: "+",
      tone: "credit_repayment",
    };
  }

  if (resolvedKind === ENTRY_KINDS.OPERATING) {
    if (rawType === "income") {
      return {
        isUnknown: false,
        isOperating: true,
        isCashMovement: false,
        entryKind: ENTRY_KINDS.OPERATING,
        type: "income",
        label: "Income",
        shortLabel: "Income",
        drawerImpact: "in",
        sign: 1,
        signPrefix: "+",
        tone: "income",
      };
    }
    if (rawType === "expense") {
      return {
        isUnknown: false,
        isOperating: true,
        isCashMovement: false,
        entryKind: ENTRY_KINDS.OPERATING,
        type: "expense",
        label: "Expense",
        shortLabel: "Expense",
        drawerImpact: "out",
        sign: -1,
        signPrefix: "−",
        tone: "expense",
      };
    }
  }

  const movement = getMovementOption(resolvedKind);
  if (movement && rawType === movement.derivedType) {
    return {
      isUnknown: false,
      isOperating: false,
      isCashMovement: true,
      entryKind: movement.entryKind,
      type: movement.derivedType,
      label: movement.shortLabel,
      shortLabel: movement.shortLabel,
      drawerImpact: movement.drawerImpact,
      sign: movement.sign,
      signPrefix: movement.signPrefix,
      tone: movement.tone,
    };
  }

  return {
    isUnknown: true,
    isOperating: false,
    isCashMovement: false,
    entryKind: typeof rawKind === "string" ? rawKind : null,
    type: typeof rawType === "string" ? rawType : null,
    label: "Unrecognized entry",
    shortLabel: "Unrecognized",
    drawerImpact: "neutral",
    sign: 0,
    signPrefix: "",
    tone: "unknown",
  };
}

/**
 * Resolve signed amount input suitable for formatCurrency(value, { signed: true }).
 * Unknown entries return null sign so callers format them neutrally.
 *
 * @param {object | null | undefined} tx
 * @returns {{ signedAmountValue: string, isUnknown: boolean, sign: number, tone: string }}
 */
export function getSignedAmountSpec(tx) {
  const cls = resolveTransactionClassification(tx);
  const rawAmt = String(tx?.amount ?? "0.00").replace(/^[+-]/, "");
  if (cls.isUnknown) {
    return {
      signedAmountValue: rawAmt,
      isUnknown: true,
      sign: 0,
      tone: cls.tone,
    };
  }
  return {
    signedAmountValue: cls.sign < 0 ? `-${rawAmt}` : rawAmt,
    isUnknown: false,
    sign: cls.sign,
    tone: cls.tone,
  };
}

/**
 * Build a validated API creation/update payload matching the backend 05B.2 contract.
 * Prevents stale hidden operating category/payment_method values from leaking into movements.
 *
 * @param {{
 *   entryMode: "income" | "expense" | "cash_movement",
 *   movementKind?: string,
 *   amount: string,
 *   description: string,
 *   category?: string,
 *   payment_method?: string,
 *   business_date: string,
 *   transaction_time: string,
 * }} form
 */
export function buildClassificationPayload(form) {
  if (form.entryMode === "cash_movement") {
    const movement = getMovementOption(form.movementKind);
    if (!movement) {
      throw new Error("Please select a cash movement action.");
    }
    return {
      entry_kind: movement.entryKind,
      type: movement.derivedType,
      amount: String(form.amount ?? "").trim(),
      description: String(form.description ?? "").trim(),
      category: "Cash movement",
      payment_method: "cash",
      business_date: form.business_date,
      transaction_time: form.transaction_time,
    };
  }

  const opType = form.entryMode === "expense" ? "expense" : "income";
  const allowedMethod =
    form.payment_method === "card" || form.payment_method === "mobile_money"
      ? form.payment_method
      : "cash";
  return {
    entry_kind: ENTRY_KINDS.OPERATING,
    type: opType,
    amount: String(form.amount ?? "").trim(),
    description: String(form.description ?? "").trim(),
    category: (form.category && String(form.category).trim()) || (opType === "income" ? "Sales" : "Supplies"),
    payment_method: allowedMethod,
    business_date: form.business_date,
    transaction_time: form.transaction_time,
  };
}

/**
 * Return the next description when changing movement kind.
 * Updates blank or auto-prefilled default descriptions; preserves customer-typed text.
 *
 * @param {string} currentDescription
 * @param {string} nextMovementKind
 * @returns {string}
 */
export function resolveNextMovementDescription(currentDescription, nextMovementKind) {
  const movement = getMovementOption(nextMovementKind);
  if (!movement) return currentDescription;
  const trimmed = String(currentDescription ?? "").trim();
  if (!trimmed || DEFAULT_MOVEMENT_DESCRIPTIONS.has(trimmed)) {
    return movement.defaultDescription;
  }
  return currentDescription;
}

/**
 * Return whether switching between an existing entry and edited entry crosses the
 * operating vs. cash-movement boundary (requiring user confirmation before saving).
 *
 * @param {object | null | undefined} existingTx
 * @param {"income" | "expense" | "cash_movement"} nextEntryMode
 * @returns {{ changed: boolean, fromOperating: boolean, toOperating: boolean }}
 */
export function detectScopeBoundaryChange(existingTx, nextEntryMode) {
  if (!existingTx) {
    return { changed: false, fromOperating: false, toOperating: false };
  }
  const existingCls = resolveTransactionClassification(existingTx);
  const fromOperating = existingCls.isOperating;
  const toOperating = nextEntryMode !== "cash_movement";
  return {
    changed: !existingCls.isUnknown && fromOperating !== toOperating,
    fromOperating,
    toOperating,
  };
}

/**
 * Validate whether an API response payload represents a valid operating or movement transaction.
 * Rejects unrecognized classifications or contradictory type/payment combinations.
 *
 * @param {unknown} data
 * @returns {boolean}
 */
export function isValidClassificationPayload(data) {
  if (
    !data ||
    typeof data !== "object" ||
    data.id === undefined ||
    data.id === null ||
    typeof data.business_date !== "string" ||
    data.business_date.length === 0 ||
    typeof data.amount !== "string"
  ) {
    return false;
  }
  const cls = resolveTransactionClassification(data);
  if (cls.isUnknown) return false;
  if (cls.entryKind === ENTRY_KINDS.CREDIT_SALE) {
    return data.payment_method === null || data.payment_method === undefined;
  }
  if (typeof data.payment_method !== "string") return false;
  if (cls.isCashMovement && data.payment_method !== "cash") return false;
  if (
    (cls.isOperating || cls.entryKind === ENTRY_KINDS.CREDIT_REPAYMENT) &&
    !["cash", "card", "mobile_money"].includes(data.payment_method)
  ) {
    return false;
  }
  return true;
}

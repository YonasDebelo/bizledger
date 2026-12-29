/**
 * Exact BigInt minor-unit helpers for customer credit (Dubé) previews and validation.
 * Avoids binary floating-point rounding drift in previews.
 */

const MONEY_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

export function toMinorUnits(raw) {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned) return null;
  if (!MONEY_REGEX.test(cleaned)) return null;
  const [intPart, fracPart = ""] = cleaned.split(".");
  return BigInt(`${intPart}${fracPart.padEnd(2, "0")}`);
}

export function fromMinorUnits(minor) {
  if (minor === null || minor === undefined) return "0.00";
  const isNeg = minor < 0n;
  const abs = isNeg ? -minor : minor;
  const str = abs.toString().padStart(3, "0");
  return `${isNeg ? "-" : ""}${str.slice(0, -2)}.${str.slice(-2)}`;
}

/**
 * Compute live preview for a credit sale (Dubé) before saving.
 *
 * @param {string} saleAmountInput
 * @param {string} initialPaymentInput
 * @param {string} initialMethod
 */
export function computeCreditSalePreview(saleAmountInput, initialPaymentInput, initialMethod = "cash") {
  const saleMinor = toMinorUnits(saleAmountInput);
  if (saleMinor === null || saleMinor <= 0n) {
    return null;
  }
  const rawInit = String(initialPaymentInput ?? "").trim();
  const initMinor = rawInit === "" ? 0n : toMinorUnits(rawInit);
  if (initMinor === null) {
    return {
      saleAmount: fromMinorUnits(saleMinor),
      paidNow: "0.00",
      outstanding: fromMinorUnits(saleMinor),
      drawerImpact: "0.00",
      invalidInitial: true,
      initialExceedsSale: false,
    };
  }
  if (initMinor > saleMinor) {
    return {
      saleAmount: fromMinorUnits(saleMinor),
      paidNow: fromMinorUnits(initMinor),
      outstanding: "0.00",
      drawerImpact: "0.00",
      invalidInitial: true,
      initialExceedsSale: true,
    };
  }

  const outstandingMinor = saleMinor - initMinor;
  const drawerMinor = initMinor > 0n && initialMethod === "cash" ? initMinor : 0n;
  return {
    saleAmount: fromMinorUnits(saleMinor),
    paidNow: fromMinorUnits(initMinor),
    outstanding: fromMinorUnits(outstandingMinor),
    drawerImpact: fromMinorUnits(drawerMinor),
    invalidInitial: false,
    initialExceedsSale: false,
  };
}

/**
 * Compute live preview for a repayment against an outstanding credit sale.
 *
 * @param {string} remainingBalanceStr
 * @param {string} repaymentInput
 * @param {string} paymentMethod
 */
export function computeRepaymentPreview(remainingBalanceStr, repaymentInput, paymentMethod = "cash") {
  const remainingMinor = toMinorUnits(remainingBalanceStr);
  if (remainingMinor === null) return null;

  const repayMinor = toMinorUnits(repaymentInput);
  if (repayMinor === null || repayMinor <= 0n) {
    return {
      valid: false,
      exceeds: false,
      remainingAfter: fromMinorUnits(remainingMinor),
      drawerIncrease: "0.00",
    };
  }

  if (repayMinor > remainingMinor) {
    return {
      valid: false,
      exceeds: true,
      remainingAfter: "0.00",
      drawerIncrease: "0.00",
    };
  }

  const afterMinor = remainingMinor - repayMinor;
  const drawerMinor = paymentMethod === "cash" ? repayMinor : 0n;
  return {
    valid: true,
    exceeds: false,
    remainingAfter: fromMinorUnits(afterMinor),
    drawerIncrease: fromMinorUnits(drawerMinor),
  };
}

function minorOf(value) {
  return toMinorUnits(String(value ?? "0.00").replace(/^-/, "")) ?? 0n;
}

/**
 * Derive exact non-overlapping credit payment totals from a daily summary or closing record.
 * Satisfies:
 *   creditSales = paidAtSale + unpaidAtSale
 *   totalPayments = paidAtSale + laterRepayments
 *   cashRepaid = initialCash + laterCash
 *   digitalRepaid = initialCard + initialMomo + laterCard + laterMomo
 */
export function computeCreditPaymentBreakdown(record) {
  const issuedMinor = minorOf(record?.credit_sales_total ?? record?.credit_issued);
  const initCashMinor = minorOf(record?.credit_initial_cash);
  const initCardMinor = minorOf(record?.credit_initial_card);
  const initMomoMinor = minorOf(record?.credit_initial_mobile_money);
  const laterCashMinor = minorOf(record?.credit_repayments_cash);
  const laterCardMinor = minorOf(record?.credit_repayments_card);
  const laterMomoMinor = minorOf(record?.credit_repayments_mobile_money);

  const hasChannelFields =
    record?.credit_initial_cash !== undefined ||
    record?.credit_initial_card !== undefined ||
    record?.credit_initial_mobile_money !== undefined ||
    record?.credit_repayments_cash !== undefined;

  const unpaidMinor =
    record?.new_unpaid_credit !== undefined
      ? minorOf(record.new_unpaid_credit)
      : issuedMinor;

  const paidAtSaleMinor = hasChannelFields
    ? initCashMinor + initCardMinor + initMomoMinor
    : issuedMinor >= unpaidMinor
      ? issuedMinor - unpaidMinor
      : 0n;

  const totalPaymentsMinor =
    record?.credit_repayments_total !== undefined
      ? minorOf(record.credit_repayments_total)
      : record?.repayments_received !== undefined
        ? minorOf(record.repayments_received)
        : paidAtSaleMinor + laterCashMinor + laterCardMinor + laterMomoMinor;

  const laterRepaymentsMinor = hasChannelFields
    ? laterCashMinor + laterCardMinor + laterMomoMinor
    : record?.subsequent_repayments !== undefined
      ? minorOf(record.subsequent_repayments)
      : totalPaymentsMinor >= paidAtSaleMinor
        ? totalPaymentsMinor - paidAtSaleMinor
        : 0n;

  const cashRepaidMinor = initCashMinor + laterCashMinor;
  const digitalRepaidMinor = initCardMinor + initMomoMinor + laterCardMinor + laterMomoMinor;

  return {
    issued: fromMinorUnits(issuedMinor),
    paidAtSale: fromMinorUnits(paidAtSaleMinor),
    unpaidAtSale: fromMinorUnits(unpaidMinor),
    laterRepayments: fromMinorUnits(laterRepaymentsMinor),
    totalPayments: fromMinorUnits(totalPaymentsMinor),
    cashRepaid: fromMinorUnits(cashRepaidMinor),
    digitalRepaid: fromMinorUnits(digitalRepaidMinor),
  };
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeCreditPaymentBreakdown,
  computeCreditSalePreview,
  computeRepaymentPreview,
} from "../src/utils/creditMath.js";
import {
  computeCreditCashReceivedPreview,
  computeExpectedCashPreview,
} from "../src/utils/reconciliationPreview.js";
import { isValidClassificationPayload, resolveTransactionClassification } from "../src/utils/transactionClassification.js";

describe("customer credit (Dubé) exact minor-unit math", () => {
  it("computes fully unpaid credit sale preview (RC-05)", () => {
    const preview = computeCreditSalePreview("5000.00", "", "cash");
    assert.deepEqual(preview, {
      saleAmount: "5000.00",
      paidNow: "0.00",
      outstanding: "5000.00",
      drawerImpact: "0.00",
      invalidInitial: false,
      initialExceedsSale: false,
    });
  });

  it("computes partially paid cash credit sale preview (RC-06)", () => {
    const preview = computeCreditSalePreview("5000.00", "2000.00", "cash");
    assert.deepEqual(preview, {
      saleAmount: "5000.00",
      paidNow: "2000.00",
      outstanding: "3000.00",
      drawerImpact: "2000.00",
      invalidInitial: false,
      initialExceedsSale: false,
    });
  });

  it("excludes digital immediate payment from physical drawer cash", () => {
    const preview = computeCreditSalePreview("5000.00", "1000.00", "mobile_money");
    assert.equal(preview.outstanding, "4000.00");
    assert.equal(preview.drawerImpact, "0.00");
  });

  it("flags initial payment exceeding sale amount", () => {
    const preview = computeCreditSalePreview("1000.00", "1200.00", "cash");
    assert.equal(preview.invalidInitial, true);
    assert.equal(preview.initialExceedsSale, true);
  });

  it("computes partial and excessive repayment previews accurately (RC-07/08/09)", () => {
    const partialCash = computeRepaymentPreview("5000.00", "2000.00", "cash");
    assert.deepEqual(partialCash, {
      valid: true,
      exceeds: false,
      remainingAfter: "3000.00",
      drawerIncrease: "2000.00",
    });

    const partialMomo = computeRepaymentPreview("3000.00", "1000.00", "mobile_money");
    assert.deepEqual(partialMomo, {
      valid: true,
      exceeds: false,
      remainingAfter: "2000.00",
      drawerIncrease: "0.00",
    });

    const full = computeRepaymentPreview("2000.00", "2000.00", "cash");
    assert.equal(full.valid, true);
    assert.equal(full.remainingAfter, "0.00");

    const excess = computeRepaymentPreview("1000.00", "1500.00", "cash");
    assert.equal(excess.valid, false);
    assert.equal(excess.exceeds, true);
  });

  it("avoids floating-point drift on decimal values (0.10 + 0.20)", () => {
    const preview = computeCreditSalePreview("0.30", "0.10", "cash");
    assert.equal(preview.outstanding, "0.20");
    const creditCash = computeCreditCashReceivedPreview({
      credit_initial_cash: "0.10",
      credit_repayments_cash: "0.20",
    });
    assert.equal(creditCash, "0.30");
    const expected = computeExpectedCashPreview("1000.00", "0.00", "0.00", "0.00", creditCash);
    assert.equal(expected, "1000.30");
  });

  it("validates credit_sale and credit_repayment classifications accurately", () => {
    const sale = { id: 1, business_date: "2026-12-29", entry_kind: "credit_sale", type: "income", amount: "5000.00", payment_method: null };
    assert.equal(isValidClassificationPayload(sale), true);
    assert.equal(resolveTransactionClassification(sale).isOperating, true);
    assert.equal(resolveTransactionClassification(sale).isCredit, true);
    assert.equal(resolveTransactionClassification(sale).drawerImpact, "none");

    const repayCash = { id: 2, business_date: "2026-12-29", entry_kind: "credit_repayment", type: "collection", amount: "1000.00", payment_method: "cash" };
    assert.equal(isValidClassificationPayload(repayCash), true);
    assert.equal(resolveTransactionClassification(repayCash).isOperating, false);
    assert.equal(resolveTransactionClassification(repayCash).drawerImpact, "in");

    const repayMomo = { id: 3, business_date: "2026-12-29", entry_kind: "credit_repayment", type: "collection", amount: "1000.00", payment_method: "mobile_money" };
    assert.equal(isValidClassificationPayload(repayMomo), true);
    assert.equal(resolveTransactionClassification(repayMomo).drawerImpact, "none");
  });

  it("reconciles RC-2 credit payment breakdown and drawer cash without double counting", () => {
    const dayRecord = {
      opening_cash: "1000.00",
      cash_income: "8350.00",
      cash_expenses: "1800.00",
      bank_deposits: "2000.00",
      owner_withdrawals: "500.00",
      bank_withdrawals: "0.00",
      owner_contributions: "0.00",
      credit_sales_total: "9400.00",
      credit_initial_cash: "1000.00",
      credit_initial_card: "0.00",
      credit_initial_mobile_money: "1200.00",
      credit_repayments_cash: "1500.00",
      credit_repayments_card: "0.00",
      credit_repayments_mobile_money: "500.00",
      credit_repayments_total: "4200.00",
      new_unpaid_credit: "7200.00",
    };
    const breakdown = computeCreditPaymentBreakdown(dayRecord);
    assert.deepEqual(breakdown, {
      issued: "9400.00",
      paidAtSale: "2200.00",
      unpaidAtSale: "7200.00",
      laterRepayments: "2000.00",
      totalPayments: "4200.00",
      cashRepaid: "2500.00",
      digitalRepaid: "1700.00",
    });

    const creditCash = computeCreditCashReceivedPreview(dayRecord);
    assert.equal(creditCash, "2500.00");
    const expectedCash = computeExpectedCashPreview(
      dayRecord.opening_cash,
      dayRecord.cash_income,
      dayRecord.cash_expenses,
      "-2500.00",
      creditCash
    );
    assert.equal(expectedCash, "7550.00");
  });
});

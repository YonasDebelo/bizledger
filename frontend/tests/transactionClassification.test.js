import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CASH_MOVEMENT_OPTIONS,
  ENTRY_KINDS,
  buildClassificationPayload,
  detectScopeBoundaryChange,
  getSignedAmountSpec,
  isValidClassificationPayload,
  resolveNextMovementDescription,
  resolveTransactionClassification,
} from "../src/utils/transactionClassification.js";

describe("transactionClassification", () => {
  it("resolves all four cash movement types cleanly with non-revenue/non-expense labels and signs", () => {
    const bankWithdrawal = resolveTransactionClassification({
      entry_kind: ENTRY_KINDS.BANK_WITHDRAWAL,
      type: "cash_in",
    });
    assert.equal(bankWithdrawal.isUnknown, false);
    assert.equal(bankWithdrawal.isOperating, false);
    assert.equal(bankWithdrawal.isCashMovement, true);
    assert.equal(bankWithdrawal.label, "Bank withdrawal");
    assert.equal(bankWithdrawal.signPrefix, "+");

    const ownerContribution = resolveTransactionClassification({
      entry_kind: ENTRY_KINDS.OWNER_CONTRIBUTION,
      type: "cash_in",
    });
    assert.equal(ownerContribution.label, "Owner contribution");
    assert.equal(ownerContribution.signPrefix, "+");

    const bankDeposit = resolveTransactionClassification({
      entry_kind: ENTRY_KINDS.BANK_DEPOSIT,
      type: "cash_out",
    });
    assert.equal(bankDeposit.label, "Bank deposit");
    assert.equal(bankDeposit.signPrefix, "−");

    const ownerWithdrawal = resolveTransactionClassification({
      entry_kind: ENTRY_KINDS.OWNER_WITHDRAWAL,
      type: "cash_out",
    });
    assert.equal(ownerWithdrawal.label, "Personal withdrawal");
    assert.equal(ownerWithdrawal.signPrefix, "−");
  });

  it("supports historical records missing entry_kind when type is income or expense", () => {
    const legacyIncome = resolveTransactionClassification({ type: "income" });
    assert.equal(legacyIncome.isUnknown, false);
    assert.equal(legacyIncome.isOperating, true);
    assert.equal(legacyIncome.entryKind, ENTRY_KINDS.OPERATING);
    assert.equal(legacyIncome.label, "Income");

    const legacyExpense = resolveTransactionClassification({ type: "expense" });
    assert.equal(legacyExpense.isUnknown, false);
    assert.equal(legacyExpense.isOperating, true);
    assert.equal(legacyExpense.label, "Expense");
  });

  it("never casts unknown or contradictory entries into ordinary income or expense", () => {
    const cases = [
      { entry_kind: ENTRY_KINDS.BANK_DEPOSIT, type: "income" },
      { entry_kind: ENTRY_KINDS.OPERATING, type: "cash_out" },
      { entry_kind: "future_transfer_kind", type: "cash_in" },
      { type: "cash_out" },
      { type: "unknown_type" },
      null,
    ];

    for (const sample of cases) {
      const cls = resolveTransactionClassification(sample);
      assert.equal(cls.isUnknown, true);
      assert.equal(cls.isOperating, false);
      assert.equal(cls.shortLabel, "Unrecognized");
      assert.equal(getSignedAmountSpec({ ...sample, amount: "100.00" }).isUnknown, true);
      assert.equal(getSignedAmountSpec({ ...sample, amount: "100.00" }).signedAmountValue, "100.00");
    }
  });

  it("builds movement payloads with cash-only payment method and prevents stale operating leakage", () => {
    assert.throws(
      () =>
        buildClassificationPayload({
          entryMode: "cash_movement",
          movementKind: "",
          amount: "500.00",
          description: "Test",
          business_date: "2026-04-01",
          transaction_time: "10:00:00",
        }),
      /select a cash movement/i
    );

    const payload = buildClassificationPayload({
      entryMode: "cash_movement",
      movementKind: ENTRY_KINDS.BANK_DEPOSIT,
      amount: "5000.00",
      description: "Bank deposit",
      category: "Rent", // stale operating category should not leak
      payment_method: "mobile_money", // stale digital payment should not leak
      business_date: "2026-04-01",
      transaction_time: "14:30:00",
    });

    assert.deepEqual(payload, {
      entry_kind: "bank_deposit",
      type: "cash_out",
      amount: "5000.00",
      description: "Bank deposit",
      category: "Cash movement",
      payment_method: "cash",
      business_date: "2026-04-01",
      transaction_time: "14:30:00",
    });
  });

  it("updates auto-generated movement descriptions while preserving customer-edited descriptions", () => {
    let desc = "";
    desc = resolveNextMovementDescription(desc, ENTRY_KINDS.BANK_DEPOSIT);
    assert.equal(desc, "Bank deposit");

    desc = resolveNextMovementDescription(desc, ENTRY_KINDS.OWNER_WITHDRAWAL);
    assert.equal(desc, "Personal withdrawal");

    // User enters a custom description -> preserved when switching movement kinds
    const customDesc = "CBE Bole branch deposit";
    assert.equal(
      resolveNextMovementDescription(customDesc, ENTRY_KINDS.BANK_WITHDRAWAL),
      "CBE Bole branch deposit"
    );
  });

  it("detects scope boundary crossings only when switching between operating and cash movement", () => {
    const operatingTx = { entry_kind: "operating", type: "expense" };
    const movementTx = { entry_kind: "bank_deposit", type: "cash_out" };

    assert.equal(detectScopeBoundaryChange(operatingTx, "income").changed, false);
    assert.equal(detectScopeBoundaryChange(movementTx, "cash_movement").changed, false);

    const opToMove = detectScopeBoundaryChange(operatingTx, "cash_movement");
    assert.equal(opToMove.changed, true);
    assert.equal(opToMove.fromOperating, true);
    assert.equal(opToMove.toOperating, false);

    const moveToOp = detectScopeBoundaryChange(movementTx, "expense");
    assert.equal(moveToOp.changed, true);
    assert.equal(moveToOp.fromOperating, false);
    assert.equal(moveToOp.toOperating, true);
  });

  it("validates API response classification payloads strictly", () => {
    for (const opt of CASH_MOVEMENT_OPTIONS) {
      assert.equal(
        isValidClassificationPayload({
          id: 1,
          entry_kind: opt.entryKind,
          type: opt.derivedType,
          amount: "250.00",
          payment_method: "cash",
          business_date: "2026-04-01",
        }),
        true
      );
      assert.equal(
        isValidClassificationPayload({
          id: 1,
          entry_kind: opt.entryKind,
          type: opt.derivedType,
          amount: "250.00",
          payment_method: "card",
          business_date: "2026-04-01",
        }),
        false
      );
    }

    assert.equal(
      isValidClassificationPayload({
        id: 2,
        entry_kind: "operating",
        type: "income",
        amount: "100.00",
        payment_method: "mobile_money",
        business_date: "2026-04-01",
      }),
      true
    );
  });

  it("preserves user-entered expense description when switching to bank deposit without leaking operating category or payment", () => {
    const preservedDescription = resolveNextMovementDescription("Delivery fuel", ENTRY_KINDS.BANK_DEPOSIT);
    assert.equal(preservedDescription, "Delivery fuel");

    const payload = buildClassificationPayload({
      entryMode: "cash_movement",
      movementKind: ENTRY_KINDS.BANK_DEPOSIT,
      amount: "1200.00",
      description: preservedDescription,
      category: "Transport",
      payment_method: "card",
      business_date: "2026-04-01",
      transaction_time: "11:15:00",
    });

    assert.deepEqual(payload, {
      entry_kind: "bank_deposit",
      type: "cash_out",
      amount: "1200.00",
      description: "Delivery fuel",
      category: "Cash movement",
      payment_method: "cash",
      business_date: "2026-04-01",
      transaction_time: "11:15:00",
    });
  });
});

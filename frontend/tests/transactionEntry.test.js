import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildAddAnotherFormState,
  buildConfirmedCreationNotice,
  getDefaultCategoryForMode,
  hasUnsavedEntryDraft,
  shouldPreventEnterSubmit,
} from "../src/utils/transactionEntry.js";

describe("transactionEntry helpers", () => {
  it("resets amount and description while preserving business date, mode, and payment method on Save & add another", () => {
    const fixedNow = new Date(2026, 11, 25, 14, 7, 0);

    // Routine income with custom category and mobile_money -> category resets to Sales, payment & date preserved
    const nextIncome = buildAddAnotherFormState(
      {
        entryMode: "income",
        movementKind: "",
        amount: "250.00",
        description: "Retail teff sale",
        category: "Other",
        payment_method: "mobile_money",
        business_date: "2026-12-20",
        transaction_time: "09:15",
      },
      "2026-12-25",
      fixedNow
    );
    assert.deepEqual(nextIncome, {
      entryMode: "income",
      movementKind: "",
      amount: "",
      description: "",
      category: "Sales",
      payment_method: "mobile_money",
      business_date: "2026-12-20",
      transaction_time: "14:07",
    });

    // Expense -> category resets to Supplies, payment method preserved
    const nextExpense = buildAddAnotherFormState(
      {
        entryMode: "expense",
        movementKind: "",
        amount: "80.00",
        description: "Cleaning supplies",
        category: "Utilities",
        payment_method: "cash",
        business_date: "2026-12-25",
        transaction_time: "10:00",
      },
      "2026-12-25",
      fixedNow
    );
    assert.equal(nextExpense.entryMode, "expense");
    assert.equal(nextExpense.category, "Supplies");
    assert.equal(nextExpense.amount, "");
    assert.equal(nextExpense.description, "");
    assert.equal(nextExpense.business_date, "2026-12-25");

    // Cash movement -> keeps cash_movement mode & cash payment, clears movementKind so next action is intentional
    const nextMovement = buildAddAnotherFormState(
      {
        entryMode: "cash_movement",
        movementKind: "bank_deposit",
        amount: "5000.00",
        description: "CBE branch deposit",
        category: "Cash movement",
        payment_method: "card",
        business_date: "2026-12-22",
        transaction_time: "16:00",
      },
      "2026-12-25",
      fixedNow
    );
    assert.equal(nextMovement.entryMode, "cash_movement");
    assert.equal(nextMovement.movementKind, "");
    assert.equal(nextMovement.payment_method, "cash");
    assert.equal(nextMovement.amount, "");
    assert.equal(nextMovement.description, "");
    assert.equal(nextMovement.business_date, "2026-12-22");
  });

  it("formats clear confirmation messages for operating and cash movement entries", () => {
    assert.equal(
      buildConfirmedCreationNotice({
        entry_kind: "operating",
        type: "income",
        amount: "250.00",
        description: "Cash sale",
      }),
      "Recorded income: Cash sale (ETB 250.00)."
    );
    assert.equal(
      buildConfirmedCreationNotice({
        entry_kind: "bank_deposit",
        type: "cash_out",
        amount: "1500.00",
        description: "CBE drop",
      }),
      "Recorded bank deposit: CBE drop (ETB 1,500.00)."
    );
  });

  it("detects unsaved creation drafts without blocking clean forms or edits", () => {
    assert.equal(
      hasUnsavedEntryDraft(
        { entryMode: "income", movementKind: "", amount: "", description: "" },
        false
      ),
      false
    );
    assert.equal(
      hasUnsavedEntryDraft(
        { entryMode: "income", movementKind: "", amount: "250.00", description: "" },
        false
      ),
      true
    );
    assert.equal(
      hasUnsavedEntryDraft(
        { entryMode: "income", movementKind: "", amount: "250.00", description: "Edit" },
        true
      ),
      false
    );
  });

  it("guards Enter key against accidental submit during composition, select, textarea, or non-submit buttons", () => {
    assert.equal(
      shouldPreventEnterSubmit({ key: "Enter", isComposing: true, targetTagName: "INPUT" }),
      true
    );
    assert.equal(
      shouldPreventEnterSubmit({ key: "Enter", isComposing: false, targetTagName: "SELECT" }),
      true
    );
    assert.equal(
      shouldPreventEnterSubmit({ key: "Enter", isComposing: false, targetTagName: "TEXTAREA" }),
      true
    );
    assert.equal(
      shouldPreventEnterSubmit({
        key: "Enter",
        isComposing: false,
        targetTagName: "BUTTON",
        targetType: "button",
      }),
      true
    );
    assert.equal(
      shouldPreventEnterSubmit({
        key: "Enter",
        isComposing: false,
        targetTagName: "INPUT",
        targetType: "text",
      }),
      false
    );
    assert.equal(
      shouldPreventEnterSubmit({
        key: "Enter",
        isComposing: false,
        targetTagName: "BUTTON",
        targetType: "submit",
      }),
      false
    );
    assert.equal(getDefaultCategoryForMode("income"), "Sales");
    assert.equal(getDefaultCategoryForMode("expense"), "Supplies");
  });
});

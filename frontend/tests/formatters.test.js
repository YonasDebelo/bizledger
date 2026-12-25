import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CURRENCY_CODE,
  formatBusinessDate,
  formatCurrency,
  formatTime12h,
  getLocalIsoDate,
} from "../src/utils/formatters.js";

describe("formatCurrency", () => {
  it("formats standard positive decimal strings in ETB", () => {
    assert.equal(CURRENCY_CODE, "ETB");
    assert.equal(formatCurrency("25430.00"), "ETB 25,430.00");
    assert.equal(formatCurrency("1250.5"), "ETB 1,250.50");
    assert.equal(formatCurrency(".75"), "ETB 0.75");
    assert.equal(formatCurrency("00042"), "ETB 42.00");
  });

  it("handles negative, signed, and zero values correctly", () => {
    assert.equal(formatCurrency("-720.00"), "-ETB 720.00");
    assert.equal(formatCurrency("-.50"), "-ETB 0.50");
    assert.equal(formatCurrency("1250.00", { signed: true }), "+ETB 1,250.00");
    assert.equal(formatCurrency("-420.00", { signed: true }), "-ETB 420.00");
    assert.equal(formatCurrency("0.00", { signed: true }), "ETB 0.00");
    assert.equal(formatCurrency("-0.00"), "ETB 0.00");
  });

  it("preserves precision on very large amounts and rounds >2 decimals half-up", () => {
    assert.equal(
      formatCurrency("9999999999999999.99"),
      "ETB 9,999,999,999,999,999.99"
    );
    assert.equal(formatCurrency("12.345"), "ETB 12.35");
    assert.equal(formatCurrency("12.995"), "ETB 13.00");
    assert.equal(formatCurrency("-0.004"), "ETB 0.00");
  });

  it("returns fallback for null, undefined, whitespace, non-numeric, and objects", () => {
    assert.equal(formatCurrency(null), "ETB 0.00");
    assert.equal(formatCurrency(undefined, { fallback: "—" }), "—");
    assert.equal(formatCurrency("", { fallback: "—" }), "—");
    assert.equal(formatCurrency("   ", { fallback: "—" }), "—");
    assert.equal(formatCurrency("abc", { fallback: "—" }), "—");
    assert.equal(formatCurrency(NaN, { fallback: "—" }), "—");
    assert.equal(formatCurrency(Infinity, { fallback: "—" }), "—");
    assert.equal(formatCurrency(true, { fallback: "—" }), "—");
    assert.equal(formatCurrency({}, { fallback: "—" }), "—");
  });
});

describe("date and time formatters", () => {
  it("formats valid business dates and rejects calendar-overflow dates", () => {
    assert.equal(formatBusinessDate("2025-05-20"), "May 20, 2025");
    assert.equal(formatBusinessDate("2025-02-30"), "2025-02-30");
    assert.equal(formatBusinessDate("2025-13-01"), "2025-13-01");
    assert.equal(formatBusinessDate("invalid"), "invalid");
    assert.equal(formatBusinessDate(""), "");
  });

  it("formats 24h times into 12h and leaves invalid times untouched", () => {
    assert.equal(formatTime12h("11:32:00"), "11:32 AM");
    assert.equal(formatTime12h("00:05"), "12:05 AM");
    assert.equal(formatTime12h("12:00"), "12:00 PM");
    assert.equal(formatTime12h("23:59:59"), "11:59 PM");
    assert.equal(formatTime12h("09:30:15.123456"), "09:30 AM");
    assert.equal(formatTime12h("25:00"), "25:00");
    assert.equal(formatTime12h("11:75"), "11:75");
  });

  it("formats local ISO date without UTC drift", () => {
    assert.equal(getLocalIsoDate(new Date(2025, 4, 20, 23, 59, 59)), "2025-05-20");
    assert.equal(getLocalIsoDate(new Date("invalid")), "");
  });
});

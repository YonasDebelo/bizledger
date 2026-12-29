import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  DEFAULT_LANGUAGE,
  flattenTranslationKeys,
  normalizeLanguage,
  readStoredLanguage,
  SUPPORTED_LANGUAGES,
  translate,
  translateApiError,
  TRANSLATIONS,
  writeStoredLanguage,
} from "../src/i18n/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, "../src");

function walkJsxFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "i18n") continue;
      out.push(...walkJsxFiles(full));
    } else if (entry.name.endsWith(".jsx")) {
      out.push(full);
    }
  }
  return out;
}

function extractPlaceholders(str) {
  const matches = str.match(/\{\{(\w+)\}\}/g) || [];
  return [...new Set(matches)].sort();
}

describe("i18n coverage and parity", () => {
  it("exposes English, Amharic, and Afaan Oromoo with stable codes", () => {
    const codes = SUPPORTED_LANGUAGES.map((l) => l.code);
    assert.deepEqual(codes, ["en", "am", "om"]);
    assert.equal(DEFAULT_LANGUAGE, "en");
  });

  it("maintains 100% key parity across en, am, and om with non-empty strings", () => {
    const enFlat = flattenTranslationKeys(TRANSLATIONS.en);
    const enKeys = Object.keys(enFlat).sort();
    assert.ok(enKeys.length >= 200, `Expected comprehensive dictionary, got ${enKeys.length} keys`);

    for (const lang of ["am", "om"]) {
      const flat = flattenTranslationKeys(TRANSLATIONS[lang]);
      const keys = Object.keys(flat).sort();
      const missing = enKeys.filter((k) => !(k in flat));
      const extra = keys.filter((k) => !(k in enFlat));
      const empty = keys.filter((k) => typeof flat[k] !== "string" || flat[k].trim() === "");

      assert.deepEqual(missing, [], `Missing keys in ${lang}: ${missing.join(", ")}`);
      assert.deepEqual(extra, [], `Extra orphan keys in ${lang}: ${extra.join(", ")}`);
      assert.deepEqual(empty, [], `Empty translations in ${lang}: ${empty.join(", ")}`);
    }
  });

  it("preserves identical {{interpolation}} placeholders across en, am, and om", () => {
    const enFlat = flattenTranslationKeys(TRANSLATIONS.en);
    for (const [key, enVal] of Object.entries(enFlat)) {
      const expectedVars = extractPlaceholders(enVal);
      for (const lang of ["am", "om"]) {
        const localized = TRANSLATIONS[lang];
        const flat = flattenTranslationKeys(localized);
        const actualVars = extractPlaceholders(flat[key]);
        assert.deepEqual(
          actualVars,
          expectedVars,
          `Placeholder mismatch for '${key}' in '${lang}': expected ${expectedVars}, got ${actualVars}`
        );
      }
    }
  });

  it("falls back to English for unknown keys/languages and interpolates safely", () => {
    assert.equal(normalizeLanguage("am-ET"), "am");
    assert.equal(normalizeLanguage("OM"), "om");
    assert.equal(normalizeLanguage("fr"), "en");
    assert.equal(normalizeLanguage(null), "en");

    assert.equal(translate("am", "nav.credit"), "የደንበኛ ዱቤ");
    assert.equal(translate("om", "nav.credit"), "Liqii maamilaa");
    assert.equal(translate("xx", "nav.credit"), "Customer credit");
    assert.equal(translate("en", "missing.deep.key"), "missing.deep.key");
    assert.equal(
      translate("en", "dashboard.overviewFor", { date: "Dec 29, 2026" }),
      "Daily overview for Dec 29, 2026"
    );
  });

  it("persists and recovers language safely using mock storage", () => {
    const mem = new Map();
    const storage = {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => mem.set(k, String(v)),
    };
    writeStoredLanguage("am", storage);
    assert.equal(readStoredLanguage(storage), "am");
    mem.set("bizledger.language", "invalid");
    assert.equal(readStoredLanguage(storage), "en");
  });

  it("maps structured API error codes without exposing raw backend exceptions", () => {
    const rawErr = { status: 409, code: "REPAYMENT_EXCEEDS_BALANCE", message: "SQL internal detail" };
    const enMsg = translateApiError("en", rawErr);
    const amMsg = translateApiError("am", rawErr);
    const omMsg = translateApiError("om", rawErr);
    assert.ok(!enMsg.includes("SQL internal"));
    assert.ok(enMsg.includes("exceeds"));
    assert.ok(amMsg.length > 0 && amMsg !== enMsg);
    assert.ok(omMsg.length > 0 && omMsg !== enMsg);
  });

  it("includes credit cash terms in drawer cash equations across en, am, and om", () => {
    for (const lang of ["en", "am", "om"]) {
      const eq = translate(lang, "closing.equationFull");
      const foot = translate(lang, "closing.equationFootnote");
      assert.ok(eq.length > 30, `Equation too short in ${lang}`);
      assert.ok(foot.length > 30, `Footnote too short in ${lang}`);
    }
    assert.match(translate("en", "closing.equationFull"), /credit paid at sale/i);
    assert.match(translate("en", "closing.equationFull"), /later credit repayments/i);
    assert.match(translate("am", "closing.equationFull"), /ዱቤ/);
    assert.match(translate("om", "closing.equationFull"), /Liqii/i);
    assert.match(translate("am", "closing.equationFootnote"), /በኋላ/);
    assert.match(translate("om", "closing.equationFootnote"), /boodaa/i);
  });

  it("contains real Ethiopic text in Amharic core workflows and distinct Oromoo labels", () => {
    const coreKeys = [
      "auth.loginButton",
      "nav.dashboard",
      "nav.transactions",
      "nav.credit",
      "nav.closing",
      "closing.physicalCount",
      "closing.mismatchTitle",
      "closing.bankWithdrawals",
      "closing.ownerWithdrawals",
      "entry.moneyIntoDrawer",
      "entry.moneyOutOfDrawer",
      "entry.confirmReclassifyTitle",
      "transactions.cashOnlyNote",
      "print.paidAtSale",
      "print.laterRepayments",
    ];
    for (const key of coreKeys) {
      const enVal = translate("en", key);
      const amVal = translate("am", key);
      const omVal = translate("om", key);
      assert.match(amVal, /[\u1200-\u137F]/, `Expected Ethiopic script for '${key}' in am, got: ${amVal}`);
      assert.notEqual(omVal, enVal, `Expected translated Oromoo value for '${key}', got English`);
    }
  });

  it("leaves no untranslated hardcoded JSX text nodes or accessibility attributes", () => {
    const files = walkJsxFiles(SRC_ROOT);
    const patAttr = /\b(aria-label|placeholder|title)="([A-Za-z][^"{]*)"/g;
    const patText = />([A-Za-z][A-Za-z0-9 ,.&()/—–-]{3,})</g;
    const allow = new Set(["BizLedger", "ETB", "0.00", "you@example.com"]);
    const findings = [];

    for (const file of files) {
      const rel = path.relative(SRC_ROOT, file);
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, idx) => {
        for (const m of line.matchAll(patAttr)) {
          if (!allow.has(m[2])) findings.push(`${rel}:${idx + 1} ${m[1]}="${m[2]}"`);
        }
        for (const m of line.matchAll(patText)) {
          const txt = m[1].trim();
          if (!allow.has(txt)) findings.push(`${rel}:${idx + 1} >${txt}<`);
        }
      });
    }
    assert.deepEqual(findings, [], `Hardcoded English strings found:\n${findings.join("\n")}`);
  });
});

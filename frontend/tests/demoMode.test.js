import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { demoApi, DEMO_LAUNCH_TIMEOUT_MS, DEMO_STATUS_TIMEOUT_MS } from "../src/api/demoApi.js";
import { translate, translateApiError } from "../src/i18n/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, "../src");

describe("demo mode API client and localization", () => {
  it("calls demo endpoints with credentials, bounded timeouts, and optional Idempotency-Key", async () => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({ demo_mode: true, registration_enabled: false, session_ttl_minutes: 120 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    try {
      assert.ok(DEMO_STATUS_TIMEOUT_MS >= 5000 && DEMO_STATUS_TIMEOUT_MS <= 30000);
      assert.ok(DEMO_LAUNCH_TIMEOUT_MS >= 15000 && DEMO_LAUNCH_TIMEOUT_MS <= 60000);

      await demoApi.getStatus();
      assert.equal(calls[0].url, "/api/demo/status");
      assert.equal(calls[0].init.credentials, "include");
      assert.ok(calls[0].init.signal instanceof AbortSignal);

      const testKey = "11111111-2222-4333-8444-555555555555";
      await demoApi.createSession({ idempotencyKey: testKey });
      assert.equal(calls[1].url, "/api/demo/session");
      assert.equal(calls[1].init.method, "POST");
      assert.equal(calls[1].init.headers.get("Idempotency-Key"), testKey);
      assert.ok(calls[1].init.signal instanceof AbortSignal);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("translates all demo backend error codes across en, am, and om", () => {
    const codes = [
      "DEMO_MODE_DISABLED",
      "DEMO_REGISTRATION_DISABLED",
      "DEMO_LOGIN_DISABLED",
      "DEMO_SESSION_EXPIRED",
      "DEMO_RATE_LIMITED",
      "DEMO_CAPACITY_REACHED",
      "DEMO_UNAVAILABLE",
    ];
    for (const code of codes) {
      const err = { status: 403, code, message: "internal detail should never leak" };
      const en = translateApiError("en", err);
      const am = translateApiError("am", err);
      const om = translateApiError("om", err);
      assert.ok(!en.includes("internal detail"));
      assert.match(am, /[\u1200-\u137F]/, `Expected Ethiopic text for ${code}`);
      assert.notEqual(om, en, `Expected Oromoo translation for ${code}`);
    }
  });

  it("keeps demo frontend source free of hardcoded credentials or shared demo emails", () => {
    const filesToCheck = [
      path.join(SRC_ROOT, "pages/DemoLandingPage.jsx"),
      path.join(SRC_ROOT, "components/demo/DemoBanner.jsx"),
      path.join(SRC_ROOT, "api/demoApi.js"),
    ];
    for (const file of filesToCheck) {
      const content = fs.readFileSync(file, "utf8");
      assert.doesNotMatch(content, /@demo\.(local|invalid|com)/i);
      assert.doesNotMatch(content, /password\s*[:=]\s*["'][^"']+["']/i);
    }
  });

  it("handles singular/plural overdue customer wording and accurate demo retention disclaimers", () => {
    assert.equal(
      translate("en", "dashboard.overdueAlertOne", { amount: "ETB 2,500.00", count: 1 }),
      "ETB 2,500.00 overdue (1 customer)"
    );
    assert.equal(
      translate("en", "dashboard.overdueAlert", { amount: "ETB 2,500.00", count: 2 }),
      "ETB 2,500.00 overdue (2 customers)"
    );
    assert.match(translate("am", "dashboard.overdueAlertOne", { amount: "ETB 100.00", count: 1 }), /1 ደንበኛ/);
    assert.match(translate("om", "dashboard.overdueAlertOne", { amount: "ETB 100.00", count: 1 }), /maamila 1/);

    const disclaimerEn = translate("en", "demo.disclaimerBody", { minutes: 120 });
    assert.match(disclaimerEn, /fictional/i);
    assert.match(disclaimerEn, /later cleanup/i);
    assert.match(disclaimerEn, /do not enter real personal or financial data/i);
    assert.doesNotMatch(disclaimerEn, /immediately deleted/i);

    const bannerEn = translate("en", "demo.bannerSubtext");
    assert.match(bannerEn, /fictional data only/i);
    assert.match(bannerEn, /removed later/i);
  });
});

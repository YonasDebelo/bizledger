import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/api/client.js";
import { closingsApi } from "../src/api/closingsApi.js";

describe("closingsApi client", () => {
  it("sends closing mutations with credentials and X-CSRF-Token", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const calls = [];

    globalThis.document = { cookie: "csrf_token=close-csrf-123" };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ business_date: "2025-05-20", status: "open" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    try {
      await closingsApi.getByDate("2025-05-20");
      await closingsApi.setOpeningCash("2025-05-20", "5000.00");
      await closingsApi.setCountedCash("2025-05-20", "17400.00");
      await closingsApi.closeDay("2025-05-20", "17400.00", "5000.00");
      await closingsApi.reopenDay("2025-05-20");

      assert.equal(calls.length, 5);
      assert.equal(calls[0].url, "/api/closings/2025-05-20");
      assert.equal(calls[0].init.method, "GET");

      assert.equal(calls[1].url, "/api/closings/2025-05-20/opening-cash");
      assert.equal(calls[1].init.method, "PUT");
      assert.equal(calls[1].init.headers.get("X-CSRF-Token"), "close-csrf-123");
      assert.deepEqual(calls[1].body, { opening_cash: "5000.00" });

      assert.equal(calls[2].url, "/api/closings/2025-05-20/counted-cash");
      assert.deepEqual(calls[2].body, { counted_cash: "17400.00" });

      assert.equal(calls[3].url, "/api/closings/2025-05-20/close");
      assert.equal(calls[3].init.method, "POST");
      assert.deepEqual(calls[3].body, { counted_cash: "17400.00", opening_cash: "5000.00" });

      assert.equal(calls[4].url, "/api/closings/2025-05-20/reopen");
      assert.equal(calls[4].init.method, "POST");

      const ac = new AbortController();
      await closingsApi.getByDate("2025-05-21", { signal: ac.signal });
      assert.equal(calls[5].url, "/api/closings/2025-05-21");
      assert.equal(calls[5].init.signal, ac.signal);
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("propagates 409 Conflict ApiError when business day is locked", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;

    globalThis.document = { cookie: "csrf_token=tok" };
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: "Business day 2025-05-20 is closed." }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });

    try {
      await assert.rejects(
        () => closingsApi.setOpeningCash("2025-05-20", "1000.00"),
        (err) => err instanceof ApiError && err.status === 409
      );
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });
});

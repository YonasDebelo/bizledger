import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { transactionsApi } from "../src/api/transactionsApi.js";

describe("transactionsApi client", () => {
  it("builds filtered query strings and omits empty params", async () => {
    const prevFetch = globalThis.fetch;
    const calls = [];

    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ items: [], total: 0, page: 1, page_size: 8, total_pages: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    try {
      await transactionsApi.list({
        business_date: "2025-05-20",
        search: "",
        type: "income",
        payment_method: "mobile_money",
        page: 2,
        page_size: 8,
      });

      assert.equal(
        calls[0].url,
        "/api/transactions?business_date=2025-05-20&type=income&payment_method=mobile_money&page=2&page_size=8"
      );
      assert.equal(calls[0].init.method, "GET");
      assert.equal(calls[0].init.credentials, "include");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("handles 204 No Content on remove and attaches CSRF header", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const calls = [];

    globalThis.document = { cookie: "csrf_token=tok123" };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    };

    try {
      const result = await transactionsApi.remove(42);
      assert.equal(result, null);
      assert.equal(calls[0].url, "/api/transactions/42");
      assert.equal(calls[0].init.method, "DELETE");
      assert.equal(calls[0].init.credentials, "include");
      assert.equal(calls[0].init.headers.get("X-CSRF-Token"), "tok123");
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });
});

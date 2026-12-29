import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { transactionsApi } from "../src/api/transactionsApi.js";
import { InvalidCreationResponseError } from "../src/utils/transactionSubmission.js";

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
        entry_scope: "cash_movement",
        entry_kind: "bank_deposit",
        type: "income",
        payment_method: "mobile_money",
        page: 2,
        page_size: 8,
      });

      assert.equal(
        calls[0].url,
        "/api/transactions?business_date=2025-05-20&entry_scope=cash_movement&entry_kind=bank_deposit&type=income&payment_method=mobile_money&page=2&page_size=8"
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
      assert.equal(calls[0].init.headers.get("Idempotency-Key"), null);
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("sends Idempotency-Key on create and accepts 201 and 200 replay responses", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const calls = [];
    const key = "11111111-1111-4111-8111-111111111111";

    globalThis.document = { cookie: "csrf_token=tok123" };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          id: 99,
          type: "income",
          amount: "5000.00",
          description: "Cash Sale",
          category: "Sales",
          payment_method: "cash",
          business_date: "2026-04-01",
          transaction_time: "09:15:00",
        }),
        {
          status: calls.length === 1 ? 201 : 200,
          headers: {
            "content-type": "application/json",
            ...(calls.length === 2 ? { "Idempotency-Replayed": "true" } : {}),
          },
        }
      );
    };

    const payload = {
      type: "income",
      amount: "5000.00",
      description: "Cash Sale",
      category: "Sales",
      payment_method: "cash",
      business_date: "2026-04-01",
      transaction_time: "09:15:00",
    };

    try {
      const created = await transactionsApi.create(payload, { idempotencyKey: key });
      const replayed = await transactionsApi.create(payload, { idempotencyKey: key });
      assert.equal(created.id, 99);
      assert.equal(replayed.id, 99);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, "/api/transactions");
      assert.equal(calls[0].init.method, "POST");
      assert.equal(calls[0].init.headers.get("Idempotency-Key"), key);
      assert.equal(calls[0].init.headers.get("X-CSRF-Token"), "tok123");
      assert.equal(calls[1].init.headers.get("Idempotency-Key"), key);
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("refuses unkeyed or invalid UUIDv4 create calls without calling fetch", async () => {
    const prevFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 201 });
    };

    try {
      await assert.rejects(
        () => transactionsApi.create({ amount: "10.00" }),
        /UUIDv4 idempotencyKey/
      );
      await assert.rejects(
        () => transactionsApi.create({ amount: "10.00" }, { idempotencyKey: "not-a-uuid" }),
        /UUIDv4 idempotencyKey/
      );
      await assert.rejects(
        () =>
          transactionsApi.create(
            { amount: "10.00" },
            { idempotencyKey: "11111111-1111-1111-8111-111111111111" }
          ),
        /UUIDv4 idempotencyKey/
      );
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("treats unusable 2xx create response bodies as uncertain InvalidCreationResponseError", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const key = "22222222-2222-4222-8222-222222222222";

    globalThis.document = { cookie: "csrf_token=tok123" };
    let callIdx = 0;
    globalThis.fetch = async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response("<html>proxy ok</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    };

    try {
      await assert.rejects(
        () => transactionsApi.create({ amount: "10.00" }, { idempotencyKey: key }),
        (err) => err instanceof InvalidCreationResponseError && err.isUncertain === true
      );
      await assert.rejects(
        () => transactionsApi.create({ amount: "10.00" }, { idempotencyKey: key }),
        (err) => err instanceof InvalidCreationResponseError && err.isUncertain === true
      );
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("does not attach Idempotency-Key on update", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const calls = [];

    globalThis.document = { cookie: "csrf_token=tok123" };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 7, amount: "15.00" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    try {
      await transactionsApi.update(7, { amount: "15.00" });
      assert.equal(calls[0].url, "/api/transactions/7");
      assert.equal(calls[0].init.method, "PUT");
      assert.equal(calls[0].init.headers.get("Idempotency-Key"), null);
      assert.equal(calls[0].init.headers.get("X-CSRF-Token"), "tok123");
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("aborts hung create requests on timeout so UI can recover safely", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const key = "33333333-3333-4333-8333-333333333333";

    globalThis.document = { cookie: "csrf_token=tok123" };
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });

    try {
      await assert.rejects(
        () => transactionsApi.create({ amount: "10.00" }, { idempotencyKey: key, timeoutMs: 25 }),
        (err) => err?.name === "AbortError"
      );
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("supports creating and replaying cash movement transactions safely", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const key = "44444444-4444-4444-8444-444444444444";
    const calls = [];

    globalThis.document = { cookie: "csrf_token=tok123" };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          id: 108,
          entry_kind: "bank_deposit",
          type: "cash_out",
          amount: "5000.00",
          description: "Bank deposit",
          category: "Cash movement",
          payment_method: "cash",
          business_date: "2026-04-01",
          transaction_time: "15:00:00",
        }),
        {
          status: calls.length === 1 ? 201 : 200,
          headers: {
            "content-type": "application/json",
            ...(calls.length === 2 ? { "Idempotency-Replayed": "true" } : {}),
          },
        }
      );
    };

    const payload = {
      entry_kind: "bank_deposit",
      type: "cash_out",
      amount: "5000.00",
      description: "Bank deposit",
      category: "Cash movement",
      payment_method: "cash",
      business_date: "2026-04-01",
      transaction_time: "15:00:00",
    };

    try {
      const created = await transactionsApi.create(payload, { idempotencyKey: key });
      const replayed = await transactionsApi.create(payload, { idempotencyKey: key });
      assert.equal(created.id, 108);
      assert.equal(created.entry_kind, "bank_deposit");
      assert.equal(replayed.id, 108);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].init.headers.get("Idempotency-Key"), key);
      assert.equal(calls[1].init.headers.get("Idempotency-Key"), key);
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("forwards AbortSignal options from list() to fetch for race-safe filtering", async () => {
    const prevFetch = globalThis.fetch;
    const seenSignals = [];

    globalThis.fetch = (_url, init) => {
      seenSignals.push(init?.signal ?? null);
      return Promise.resolve(
        new Response(JSON.stringify({ items: [], total: 0, page: 1, page_size: 8, total_pages: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      );
    };

    try {
      const controller = new AbortController();
      await transactionsApi.list({ business_date: "2026-04-01", search: "Teff" }, { signal: controller.signal });
      assert.equal(seenSignals.length, 1);
      assert.equal(seenSignals[0], controller.signal);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

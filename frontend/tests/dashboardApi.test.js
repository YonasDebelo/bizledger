import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dashboardApi } from "../src/api/dashboardApi.js";

describe("dashboardApi client", () => {
  it("requests /api/dashboard with explicit YYYY-MM-DD date and credentials", async () => {
    const prevFetch = globalThis.fetch;
    const calls = [];

    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          business_date: "2025-05-20",
          total_income: "0.00",
          total_expenses: "0.00",
          net_movement: "0.00",
          cash_income: "0.00",
          cash_expenses: "0.00",
          card_income: "0.00",
          card_expenses: "0.00",
          mobile_money_income: "0.00",
          mobile_money_expenses: "0.00",
          transaction_count: 0,
          recent_transactions: [],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      );
    };

    try {
      const data = await dashboardApi.getSummary("2025-05-20");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "/api/dashboard?date=2025-05-20");
      assert.equal(calls[0].init.method, "GET");
      assert.equal(calls[0].init.credentials, "include");
      assert.equal(data.total_income, "0.00");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("forwards AbortSignal to fetch when provided", async () => {
    const prevFetch = globalThis.fetch;
    let receivedSignal = null;
    const controller = new AbortController();

    globalThis.fetch = async (_url, init) => {
      receivedSignal = init.signal;
      return new Response(JSON.stringify({ business_date: "2025-05-20" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    try {
      await dashboardApi.getSummary("2025-05-20", { signal: controller.signal });
      assert.equal(receivedSignal, controller.signal);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

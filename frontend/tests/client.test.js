import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiError, apiRequest, getCookie } from "../src/api/client.js";

describe("api client cookie & CSRF handling", () => {
  it("extracts csrf_token from document.cookie and handles malformed encoding safely", () => {
    const prevDocument = globalThis.document;
    globalThis.document = { cookie: "foo=bar; csrf_token=abc%2B123%3D; bad=%E0%A4%A" };
    try {
      assert.equal(getCookie("csrf_token"), "abc+123=");
      assert.equal(getCookie("bad"), "%E0%A4%A");
      assert.equal(getCookie("missing"), null);
    } finally {
      globalThis.document = prevDocument;
    }
  });

  it("includes credentials and attaches X-CSRF-Token on all mutating methods", async () => {
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const calls = [];

    globalThis.document = { cookie: "csrf_token=csrf-secret-token" };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    try {
      await apiRequest("/api/auth/me");
      await apiRequest("/api/auth/logout", { method: "POST" });
      await apiRequest("/api/items/1", { method: "PUT", body: { a: 1 } });
      await apiRequest("/api/items/1", { method: "PATCH", body: { a: 2 } });
      await apiRequest("/api/items/1", { method: "DELETE" });

      assert.equal(calls.length, 5);
      assert.equal(calls[0].init.credentials, "include");
      assert.equal(calls[0].init.headers.get("X-CSRF-Token"), null);

      for (let i = 1; i < calls.length; i += 1) {
        assert.equal(calls[i].init.credentials, "include");
        assert.equal(calls[i].init.headers.get("X-CSRF-Token"), "csrf-secret-token");
      }
    } finally {
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
    }
  });

  it("throws ApiError with normalized FastAPI detail on error responses", async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: "Incorrect email or password." }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });

    try {
      await assert.rejects(
        () => apiRequest("/api/auth/login", { method: "POST", body: { email: "a@b.com", password: "x" } }),
        (err) => err instanceof ApiError && err.status === 401 && err.message === "Incorrect email or password."
      );
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

import { apiRequest } from "./client.js";

export const DEMO_STATUS_TIMEOUT_MS = 15000;
export const DEMO_LAUNCH_TIMEOUT_MS = 35000;
export const DEMO_ACTION_TIMEOUT_MS = 25000;

export const demoApi = {
  getStatus(options = {}) {
    return apiRequest("/api/demo/status", {
      timeoutMs: options.timeoutMs ?? DEMO_STATUS_TIMEOUT_MS,
      signal: options.signal,
    });
  },

  createSession({ idempotencyKey, timeoutMs = DEMO_LAUNCH_TIMEOUT_MS, signal } = {}) {
    const headers = {};
    if (idempotencyKey) {
      headers["Idempotency-Key"] = idempotencyKey;
    }
    return apiRequest("/api/demo/session", {
      method: "POST",
      headers,
      timeoutMs,
      signal,
    });
  },

  resetSession({ timeoutMs = DEMO_ACTION_TIMEOUT_MS } = {}) {
    return apiRequest("/api/demo/reset", {
      method: "POST",
      timeoutMs,
    });
  },

  exitSession({ timeoutMs = DEMO_ACTION_TIMEOUT_MS } = {}) {
    return apiRequest("/api/demo/exit", {
      method: "POST",
      timeoutMs,
    });
  },
};

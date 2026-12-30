const CSRF_COOKIE_NAME = "csrf_token";
const CSRF_HEADER_NAME = "X-CSRF-Token";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   * @param {unknown} [details]
   */
  constructor(message, status, details = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    this.code =
      details && typeof details === "object" && typeof details.code === "string"
        ? details.code
        : null;
  }
}

/**
 * Read a non-HttpOnly cookie value by name from document.cookie.
 *
 * @param {string} name
 * @returns {string | null}
 */
export function getCookie(name) {
  if (typeof document === "undefined" || !document.cookie) {
    return null;
  }
  const cookies = document.cookie.split(";");
  for (const entry of cookies) {
    const [rawKey, ...rawValParts] = entry.split("=");
    if (rawKey && rawKey.trim() === name) {
      const rawVal = rawValParts.join("=").trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

function extractErrorMessage(payload, fallback) {
  if (!payload || typeof payload !== "object") {
    return fallback;
  }
  if (typeof payload.detail === "string") {
    return payload.detail;
  }
  if (Array.isArray(payload.detail) && payload.detail.length > 0) {
    const first = payload.detail[0];
    if (first && typeof first.msg === "string") {
      return first.msg;
    }
  }
  return fallback;
}

/**
 * Send an authenticated REST request using HttpOnly cookies and double-submit CSRF protection.
 *
 * @param {string} path
 * @param {RequestInit & { body?: unknown, timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
export async function apiRequest(path, options = {}) {
  const { timeoutMs, body: rawBody, headers: rawHeaders, method: rawMethod, signal: callerSignal, ...restOptions } =
    options;
  const method = (rawMethod || "GET").toUpperCase();
  const headers = new Headers(rawHeaders || {});

  let body = rawBody;
  if (body !== undefined && body !== null && !(body instanceof FormData) && typeof body !== "string") {
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    body = JSON.stringify(body);
  }

  if (MUTATING_METHODS.has(method) && !headers.has(CSRF_HEADER_NAME)) {
    const csrfToken = getCookie(CSRF_COOKIE_NAME);
    if (csrfToken) {
      headers.set(CSRF_HEADER_NAME, csrfToken);
    }
  }

  let timeoutId = null;
  let signal = callerSignal;
  let controller = null;
  const effectiveTimeoutMs = typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : 0;
  let cleanupAbortListener = null;

  if (effectiveTimeoutMs > 0 && typeof AbortController !== "undefined") {
    controller = new AbortController();
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort();
      } else {
        const onCallerAbort = () => controller.abort();
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
        cleanupAbortListener = () => callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }
    signal = controller.signal;
    timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  }

  try {
    const response = await fetch(path, {
      ...restOptions,
      method,
      headers,
      body,
      signal,
      credentials: "include",
    });

    const isJson = (response.headers.get("content-type") || "").includes("application/json");
    const data = isJson ? await response.json().catch(() => null) : null;

    if (!response.ok) {
      const message = extractErrorMessage(data, `Request failed (${response.status})`);
      const err = new ApiError(message, response.status, data);
      if (
        response.status === 401 &&
        err.code === "DEMO_SESSION_EXPIRED" &&
        typeof window !== "undefined" &&
        typeof window.dispatchEvent === "function"
      ) {
        window.dispatchEvent(new CustomEvent("bizledger:demo-expired"));
      }
      throw err;
    }

    return data;
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    if (cleanupAbortListener) {
      cleanupAbortListener();
    }
  }
}

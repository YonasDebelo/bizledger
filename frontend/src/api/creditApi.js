import { apiRequest } from "./client.js";
import { isValidUuidV4 } from "../utils/transactionSubmission.js";

function buildQuery(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      query.set(key, String(value));
    }
  });
  const str = query.toString();
  return str ? `?${str}` : "";
}

const CREATE_TIMEOUT_MS = 15_000;

export const creditApi = {
  getSummary({ date, period = "day" }, options = {}) {
    return apiRequest(
      `/api/credit/summary${buildQuery({ date, period })}`,
      options?.signal ? { signal: options.signal } : undefined
    );
  },

  listCustomers(params = {}, options = {}) {
    return apiRequest(
      `/api/credit/customers${buildQuery(params)}`,
      options?.signal ? { signal: options.signal } : undefined
    );
  },

  createCustomer(payload) {
    return apiRequest("/api/credit/customers", {
      method: "POST",
      body: payload,
    });
  },

  getCustomerDetail(customerId, { as_of } = {}, options = {}) {
    return apiRequest(
      `/api/credit/customers/${customerId}${buildQuery({ as_of })}`,
      options?.signal ? { signal: options.signal } : undefined
    );
  },

  updateCustomer(customerId, payload, { as_of } = {}) {
    return apiRequest(`/api/credit/customers/${customerId}${buildQuery({ as_of })}`, {
      method: "PUT",
      body: payload,
    });
  },

  listSales(params = {}, options = {}) {
    return apiRequest(
      `/api/credit/sales${buildQuery(params)}`,
      options?.signal ? { signal: options.signal } : undefined
    );
  },

  getSale(saleId, { as_of } = {}) {
    return apiRequest(`/api/credit/sales/${saleId}${buildQuery({ as_of })}`);
  },

  createSale(payload, options = {}) {
    const idempotencyKey = options?.idempotencyKey;
    if (!isValidUuidV4(idempotencyKey)) {
      throw new Error("A valid UUIDv4 idempotencyKey is required to create a credit sale.");
    }
    const headers = new Headers(options?.headers || {});
    headers.set("Idempotency-Key", idempotencyKey.trim().toLowerCase());
    if (options?.csrfToken && !headers.has("X-CSRF-Token")) {
      headers.set("X-CSRF-Token", options.csrfToken);
    }
    return apiRequest(`/api/credit/sales${buildQuery({ as_of: options?.as_of })}`, {
      method: "POST",
      headers,
      body: payload,
      timeoutMs: typeof options?.timeoutMs === "number" ? options.timeoutMs : CREATE_TIMEOUT_MS,
      signal: options?.signal,
    });
  },

  updateSale(saleId, payload, { as_of } = {}) {
    return apiRequest(`/api/credit/sales/${saleId}${buildQuery({ as_of })}`, {
      method: "PATCH",
      body: payload,
    });
  },

  voidSale(saleId, reason = "", { as_of } = {}) {
    return apiRequest(`/api/credit/sales/${saleId}/void${buildQuery({ as_of })}`, {
      method: "POST",
      body: { reason: reason || null },
    });
  },

  recordRepayment(saleId, payload, options = {}) {
    const idempotencyKey = options?.idempotencyKey;
    if (!isValidUuidV4(idempotencyKey)) {
      throw new Error("A valid UUIDv4 idempotencyKey is required to record a repayment.");
    }
    const headers = new Headers(options?.headers || {});
    headers.set("Idempotency-Key", idempotencyKey.trim().toLowerCase());
    if (options?.csrfToken && !headers.has("X-CSRF-Token")) {
      headers.set("X-CSRF-Token", options.csrfToken);
    }
    return apiRequest(`/api/credit/sales/${saleId}/repayments`, {
      method: "POST",
      headers,
      body: payload,
      timeoutMs: typeof options?.timeoutMs === "number" ? options.timeoutMs : CREATE_TIMEOUT_MS,
      signal: options?.signal,
    });
  },

  voidRepayment(repaymentId, reason = "") {
    return apiRequest(`/api/credit/repayments/${repaymentId}/void`, {
      method: "POST",
      body: { reason: reason || null },
    });
  },
};

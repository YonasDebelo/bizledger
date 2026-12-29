import { apiRequest } from "./client.js";
import {
  InvalidCreationResponseError,
  isValidCreatedTransactionResponse,
  isValidUuidV4,
} from "../utils/transactionSubmission.js";

function buildQueryString(params) {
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

export const transactionsApi = {
  list(params = {}, options = {}) {
    const requestOptions = options?.signal ? { signal: options.signal } : undefined;
    return apiRequest(`/api/transactions${buildQueryString(params)}`, requestOptions);
  },

  getById(id) {
    return apiRequest(`/api/transactions/${id}`);
  },

  async create(payload, options = {}) {
    const idempotencyKey = options?.idempotencyKey;
    if (!isValidUuidV4(idempotencyKey)) {
      throw new Error("A valid UUIDv4 idempotencyKey is required to create a transaction.");
    }
    const headers = new Headers(options?.headers || {});
    headers.set("Idempotency-Key", idempotencyKey.trim().toLowerCase());
    if (options?.csrfToken && !headers.has("X-CSRF-Token")) {
      headers.set("X-CSRF-Token", options.csrfToken);
    }
    const data = await apiRequest("/api/transactions", {
      method: "POST",
      headers,
      body: payload,
      timeoutMs: typeof options?.timeoutMs === "number" ? options.timeoutMs : CREATE_TIMEOUT_MS,
      signal: options?.signal,
    });
    if (!isValidCreatedTransactionResponse(data)) {
      throw new InvalidCreationResponseError();
    }
    return data;
  },

  update(id, payload) {
    return apiRequest(`/api/transactions/${id}`, {
      method: "PUT",
      body: payload,
    });
  },

  remove(id) {
    return apiRequest(`/api/transactions/${id}`, {
      method: "DELETE",
    });
  },
};

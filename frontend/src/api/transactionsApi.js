import { apiRequest } from "./client.js";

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

export const transactionsApi = {
  list(params = {}) {
    return apiRequest(`/api/transactions${buildQueryString(params)}`);
  },

  getById(id) {
    return apiRequest(`/api/transactions/${id}`);
  },

  create(payload) {
    return apiRequest("/api/transactions", {
      method: "POST",
      body: payload,
    });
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

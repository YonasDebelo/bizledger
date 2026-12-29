import { apiRequest } from "./client.js";

export const dashboardApi = {
  getSummary(businessDate, options = {}) {
    const query = new URLSearchParams({ date: businessDate }).toString();
    const requestOptions = options?.signal ? { signal: options.signal } : undefined;
    return apiRequest(`/api/dashboard?${query}`, requestOptions);
  },
};

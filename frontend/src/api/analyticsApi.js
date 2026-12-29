import { apiRequest } from "./client.js";

export const analyticsApi = {
  getPerformance({ date, range = 7 }, options = {}) {
    const query = new URLSearchParams({
      date,
      range: String(range === 30 ? 30 : 7),
    }).toString();
    return apiRequest(
      `/api/analytics/performance?${query}`,
      options?.signal ? { signal: options.signal } : undefined
    );
  },
};

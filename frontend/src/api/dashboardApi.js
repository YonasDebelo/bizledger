import { apiRequest } from "./client.js";

export const dashboardApi = {
  getSummary(businessDate) {
    const query = new URLSearchParams({ date: businessDate }).toString();
    return apiRequest(`/api/dashboard?${query}`);
  },
};

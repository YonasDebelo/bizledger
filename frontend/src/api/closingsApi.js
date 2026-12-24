import { apiRequest } from "./client.js";

export const closingsApi = {
  getByDate(businessDate, options = {}) {
    const requestOptions = options?.signal ? { signal: options.signal } : undefined;
    return apiRequest(`/api/closings/${businessDate}`, requestOptions);
  },

  setOpeningCash(businessDate, openingCash) {
    return apiRequest(`/api/closings/${businessDate}/opening-cash`, {
      method: "PUT",
      body: { opening_cash: openingCash },
    });
  },

  setCountedCash(businessDate, countedCash, openingCash = null) {
    const body = { counted_cash: countedCash };
    if (openingCash !== null && openingCash !== undefined && openingCash !== "") {
      body.opening_cash = openingCash;
    }
    return apiRequest(`/api/closings/${businessDate}/counted-cash`, {
      method: "PUT",
      body,
    });
  },

  closeDay(businessDate, countedCash, openingCash = null) {
    const body = { counted_cash: countedCash };
    if (openingCash !== null && openingCash !== undefined && openingCash !== "") {
      body.opening_cash = openingCash;
    }
    return apiRequest(`/api/closings/${businessDate}/close`, {
      method: "POST",
      body,
    });
  },

  reopenDay(businessDate) {
    return apiRequest(`/api/closings/${businessDate}/reopen`, {
      method: "POST",
    });
  },
};

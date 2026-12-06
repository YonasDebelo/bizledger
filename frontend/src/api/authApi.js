import { apiRequest } from "./client";

export const authApi = {
  register(payload) {
    return apiRequest("/api/auth/register", {
      method: "POST",
      body: payload,
    });
  },

  login(payload) {
    return apiRequest("/api/auth/login", {
      method: "POST",
      body: payload,
    });
  },

  logout() {
    return apiRequest("/api/auth/logout", {
      method: "POST",
    });
  },

  getMe() {
    return apiRequest("/api/auth/me");
  },
};

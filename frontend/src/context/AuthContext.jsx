import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { authApi } from "../api/authApi";
import { demoApi } from "../api/demoApi";
import { isAttemptOwnedByCurrentUser } from "../utils/transactionSubmission";

const AuthContext = createContext(null);
const AUTH_CHANNEL_NAME = "bizledger-auth-session";

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [demoMode, setDemoMode] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(true);
  const [demoSessionTtlMinutes, setDemoSessionTtlMinutes] = useState(null);
  const [sessionExpiredReason, setSessionExpiredReason] = useState(null);
  const [demoDataVersion, setDemoDataVersion] = useState(0);
  const [unresolvedTxAttempt, setUnresolvedTxAttempt] = useState(null);
  const activeUserIdRef = useRef(null);
  activeUserIdRef.current = user?.id ?? null;

  const broadcastAuthChange = useCallback((nextUserId) => {
    if (typeof BroadcastChannel === "undefined") return;
    try {
      const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      channel.postMessage({ type: "auth-changed", userId: nextUserId ?? null });
      channel.close();
    } catch {
      // Ignore BroadcastChannel errors in restricted contexts
    }
  }, []);

  const syncUserState = useCallback((nextUser) => {
    const nextUserId = nextUser?.id ?? null;
    activeUserIdRef.current = nextUserId;
    setUser(nextUser);
    if (nextUser) {
      setSessionExpiredReason(null);
    }
    setUnresolvedTxAttempt((prev) => {
      if (!prev) return null;
      return isAttemptOwnedByCurrentUser({
        attemptOwnerId: prev.ownerUserId,
        currentOwnerId: nextUserId,
      })
        ? prev
        : null;
    });
  }, []);

  const refreshDemoStatus = useCallback(async () => {
    try {
      const statusData = await demoApi.getStatus();
      const enabled = Boolean(statusData?.demo_mode);
      setDemoMode(enabled);
      setRegistrationEnabled(
        typeof statusData?.registration_enabled === "boolean"
          ? statusData.registration_enabled
          : !enabled
      );
      setDemoSessionTtlMinutes(
        typeof statusData?.session_ttl_minutes === "number"
          ? statusData.session_ttl_minutes
          : null
      );
      return statusData;
    } catch {
      // Keep safe commercial defaults if status probe temporarily fails.
      return null;
    }
  }, []);

  const refreshUser = useCallback(
    async ({ settleLoading = true } = {}) => {
      try {
        const currentUser = await authApi.getMe();
        syncUserState(currentUser);
        return currentUser;
      } catch (err) {
        if (err?.status === 401 && err?.code === "DEMO_SESSION_EXPIRED") {
          setSessionExpiredReason("demo_expired");
        }
        syncUserState(null);
        return null;
      } finally {
        if (settleLoading) {
          setLoading(false);
        }
      }
    },
    [syncUserState]
  );

  useEffect(() => {
    let active = true;
    Promise.allSettled([refreshDemoStatus(), refreshUser({ settleLoading: false })]).finally(() => {
      if (active) {
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [refreshDemoStatus, refreshUser]);

  useEffect(() => {
    function handleDemoExpired() {
      setSessionExpiredReason("demo_expired");
      syncUserState(null);
    }
    window.addEventListener("bizledger:demo-expired", handleDemoExpired);
    return () => {
      window.removeEventListener("bizledger:demo-expired", handleDemoExpired);
    };
  }, [syncUserState]);

  useEffect(() => {
    let channel = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
        channel.onmessage = (event) => {
          if (event?.data?.type === "auth-changed") {
            refreshUser();
          }
        };
      } catch {
        channel = null;
      }
    }

    function handleVisibilityOrFocus() {
      if (document.visibilityState === "hidden") return;
      if (activeUserIdRef.current !== null) {
        refreshUser();
      }
    }

    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    return () => {
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      if (channel) {
        channel.close();
      }
    };
  }, [refreshUser]);

  const setUnresolvedTxAttemptForUser = useCallback((attempt) => {
    if (
      !attempt ||
      !isAttemptOwnedByCurrentUser({
        attemptOwnerId: attempt.ownerUserId,
        currentOwnerId: activeUserIdRef.current,
      })
    ) {
      setUnresolvedTxAttempt(null);
      return;
    }
    setUnresolvedTxAttempt(attempt);
  }, []);

  const clearUnresolvedTxAttempt = useCallback((targetKey) => {
    setUnresolvedTxAttempt((prev) => {
      if (!prev) return null;
      if (targetKey && prev.idempotencyKey !== targetKey) {
        return prev;
      }
      return null;
    });
  }, []);

  const clearSessionExpiredReason = useCallback(() => {
    setSessionExpiredReason(null);
  }, []);

  const login = useCallback(
    async (credentials) => {
      const authenticatedUser = await authApi.login(credentials);
      syncUserState(authenticatedUser);
      broadcastAuthChange(authenticatedUser?.id ?? null);
      return authenticatedUser;
    },
    [syncUserState, broadcastAuthChange]
  );

  const register = useCallback(
    async (payload) => {
      const createdUser = await authApi.register(payload);
      syncUserState(createdUser);
      broadcastAuthChange(createdUser?.id ?? null);
      return createdUser;
    },
    [syncUserState, broadcastAuthChange]
  );

  const launchDemo = useCallback(
    async ({ idempotencyKey } = {}) => {
      const demoUser = await demoApi.createSession({ idempotencyKey });
      syncUserState(demoUser);
      broadcastAuthChange(demoUser?.id ?? null);
      return demoUser;
    },
    [syncUserState, broadcastAuthChange]
  );

  const resetDemo = useCallback(async () => {
    const result = await demoApi.resetSession();
    setUnresolvedTxAttempt(null);
    setDemoDataVersion((prev) => prev + 1);
    return result;
  }, []);

  const exitDemo = useCallback(async () => {
    try {
      await demoApi.exitSession();
    } finally {
      setSessionExpiredReason(null);
      syncUserState(null);
      broadcastAuthChange(null);
    }
  }, [syncUserState, broadcastAuthChange]);

  const logout = useCallback(async () => {
    if (user?.is_demo) {
      await exitDemo();
      return;
    }
    try {
      await authApi.logout();
    } finally {
      syncUserState(null);
      broadcastAuthChange(null);
    }
  }, [user?.is_demo, exitDemo, syncUserState, broadcastAuthChange]);

  const validUnresolvedAttempt =
    unresolvedTxAttempt &&
    isAttemptOwnedByCurrentUser({
      attemptOwnerId: unresolvedTxAttempt.ownerUserId,
      currentOwnerId: user?.id ?? null,
    })
      ? unresolvedTxAttempt
      : null;

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        demoMode,
        registrationEnabled,
        demoSessionTtlMinutes,
        sessionExpiredReason,
        clearSessionExpiredReason,
        demoDataVersion,
        login,
        register,
        launchDemo,
        resetDemo,
        exitDemo,
        logout,
        refreshUser,
        unresolvedTxAttempt: validUnresolvedAttempt,
        setUnresolvedTxAttemptForUser,
        clearUnresolvedTxAttempt,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside an AuthProvider");
  }
  return ctx;
}

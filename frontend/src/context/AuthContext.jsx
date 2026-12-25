import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { authApi } from "../api/authApi";
import { isAttemptOwnedByCurrentUser } from "../utils/transactionSubmission";

const AuthContext = createContext(null);
const AUTH_CHANNEL_NAME = "bizledger-auth-session";

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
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

  const refreshUser = useCallback(async () => {
    try {
      const currentUser = await authApi.getMe();
      syncUserState(currentUser);
      return currentUser;
    } catch {
      syncUserState(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [syncUserState]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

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

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      syncUserState(null);
      broadcastAuthChange(null);
    }
  }, [syncUserState, broadcastAuthChange]);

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
        login,
        register,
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

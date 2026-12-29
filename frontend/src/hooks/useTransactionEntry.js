import { useCallback, useEffect, useRef, useState } from "react";
import { authApi } from "../api/authApi";
import { getCookie } from "../api/client";
import { transactionsApi } from "../api/transactionsApi";
import { useAuth } from "../context/AuthContext";
import { useBusinessDate } from "../context/DateContext";
import { useI18n } from "../context/I18nContext";
import { buildConfirmedCreationNotice } from "../utils/transactionEntry";
import {
  executeSessionPinnedCreation,
  isAttemptOwnedByCurrentUser,
} from "../utils/transactionSubmission";

/**
 * Shared transaction creation, update, and lost-response recovery controller
 * used by both DashboardPage and TransactionsPage without duplicating submission
 * reliability, idempotency, or ownership guards.
 */
export function useTransactionEntry({
  onRefreshCurrentDate,
  refreshFailureMessage,
} = {}) {
  const { t, formatMoney } = useI18n();
  const effectiveRefreshMessage = refreshFailureMessage || t("transactions.refreshWarning");
  const {
    user,
    refreshUser,
    unresolvedTxAttempt,
    setUnresolvedTxAttemptForUser,
    clearUnresolvedTxAttempt,
  } = useAuth();
  const { businessDate, setBusinessDate } = useBusinessDate();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState(null);
  const [resolvingUnresolved, setResolvingUnresolved] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState("");
  const [saveConfirmation, setSaveConfirmation] = useState("");

  const mountedRef = useRef(true);
  const activeUserIdRef = useRef(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;
  const activeBusinessDateRef = useRef(businessDate);
  activeBusinessDateRef.current = businessDate;
  const refreshCallbackRef = useRef(onRefreshCurrentDate);
  refreshCallbackRef.current = onRefreshCurrentDate;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setModalOpen(false);
    setEditingTx(null);
    setResolvingUnresolved(false);
    setRefreshWarning("");
    setSaveConfirmation("");
  }, [user?.id]);

  useEffect(() => {
    setSaveConfirmation("");
  }, [businessDate]);

  useEffect(() => {
    if (!unresolvedTxAttempt) return undefined;
    function handleBeforeUnload(event) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [unresolvedTxAttempt]);

  const openCreateModal = useCallback((dayClosed = false) => {
    if (dayClosed) return;
    setEditingTx(null);
    setResolvingUnresolved(false);
    setSaveConfirmation("");
    setModalOpen(true);
  }, []);

  const openResolveModal = useCallback(() => {
    if (!unresolvedTxAttempt) return;
    setEditingTx(null);
    setResolvingUnresolved(true);
    setModalOpen(true);
  }, [unresolvedTxAttempt]);

  const openEditModal = useCallback((tx, dayClosed = false) => {
    if (dayClosed) return;
    setResolvingUnresolved(false);
    setEditingTx(tx);
    setSaveConfirmation("");
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setEditingTx(null);
    setResolvingUnresolved(false);
  }, []);

  const handleSaveTransaction = useCallback(
    async (payload, options = {}) => {
      const requestOwnerId = activeUserIdRef.current;

      if (editingTx) {
        const updated = await transactionsApi.update(editingTx.id, payload);
        if (
          !mountedRef.current ||
          !isAttemptOwnedByCurrentUser({
            attemptOwnerId: requestOwnerId,
            currentOwnerId: activeUserIdRef.current,
          })
        ) {
          return updated;
        }
        setRefreshWarning("");
        setSaveConfirmation(buildConfirmedCreationNotice(updated).replace(/^Recorded /, "Updated "));
        if (updated.business_date !== activeBusinessDateRef.current) {
          setBusinessDate(updated.business_date);
        } else if (typeof refreshCallbackRef.current === "function") {
          try {
            await refreshCallbackRef.current({ resetPage: false, targetDate: updated.business_date });
          } catch {
            if (mountedRef.current) {
              setRefreshWarning(t("dashboard.updateRefreshWarning"));
            }
          }
        }
        return updated;
      }

      const created = await executeSessionPinnedCreation({
        requestOwnerId,
        readCsrfToken: () => getCookie("csrf_token"),
        getMe: () => authApi.getMe(),
        createTransaction: ({ csrfToken }) =>
          transactionsApi.create(payload, {
            idempotencyKey: options.idempotencyKey,
            csrfToken,
          }),
        onSessionChanged: async () => {
          clearUnresolvedTxAttempt();
          await refreshUser();
        },
      });

      if (
        !mountedRef.current ||
        !isAttemptOwnedByCurrentUser({
          attemptOwnerId: requestOwnerId,
          currentOwnerId: activeUserIdRef.current,
        })
      ) {
        return created;
      }

      clearUnresolvedTxAttempt(options.idempotencyKey);
      if (unresolvedTxAttempt?.idempotencyKey === options.idempotencyKey) {
        setResolvingUnresolved(false);
      }
      setRefreshWarning("");
      setSaveConfirmation(buildConfirmedCreationNotice(created));

      if (created.business_date !== activeBusinessDateRef.current) {
        setBusinessDate(created.business_date);
      } else if (typeof refreshCallbackRef.current === "function") {
        try {
          await refreshCallbackRef.current({ resetPage: true, targetDate: created.business_date });
        } catch {
          if (mountedRef.current) {
            setRefreshWarning(effectiveRefreshMessage);
          }
        }
      }

      return created;
    },
    [
      editingTx,
      unresolvedTxAttempt,
      clearUnresolvedTxAttempt,
      refreshUser,
      setBusinessDate,
      effectiveRefreshMessage,
      t,
      formatMoney,
    ]
  );

  const handleReviewLedger = useCallback(() => {
    setModalOpen(false);
    setEditingTx(null);
    setResolvingUnresolved(false);
    if (typeof refreshCallbackRef.current === "function") {
      Promise.resolve(refreshCallbackRef.current({ resetPage: false })).catch(() => {});
    }
  }, []);

  return {
    unresolvedTxAttempt,
    setUnresolvedTxAttemptForUser,
    clearUnresolvedTxAttempt,
    modalOpen,
    editingTx,
    resolvingUnresolved,
    refreshWarning,
    setRefreshWarning,
    saveConfirmation,
    setSaveConfirmation,
    openCreateModal,
    openResolveModal,
    openEditModal,
    closeModal,
    handleSaveTransaction,
    handleReviewLedger,
  };
}

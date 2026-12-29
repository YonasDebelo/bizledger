import { useEffect, useRef, useState } from "react";
import { Banknote, CreditCard, Eye, HandCoins, MoreVertical, Pencil, Smartphone, Trash2 } from "lucide-react";
import { useI18n } from "../../context/I18nContext";
import {
  getSignedAmountSpec,
  resolveTransactionClassification,
} from "../../utils/transactionClassification";
import { StatusBadge, TypeLabel, useTranslatedPaymentLabel } from "../common/Badge";

function getAmountTextClass(tone, isVoided) {
  if (isVoided) return "text-slate-400 line-through";
  if (tone === "income") return "text-emerald-700";
  if (tone === "expense") return "text-red-600";
  if (tone === "movement_in") return "text-brand-navy";
  if (tone === "movement_out") return "text-slate-900";
  if (tone === "credit_sale") return "text-amber-800";
  if (tone === "credit_repayment") return "text-indigo-700";
  return "text-slate-700";
}

function PaymentInline({ method }) {
  const getLabel = useTranslatedPaymentLabel();
  const label = getLabel(method);
  const Icon = !method
    ? HandCoins
    : method === "cash"
      ? Banknote
      : method === "card"
        ? CreditCard
        : Smartphone;
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 whitespace-nowrap">
      <Icon className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function TransactionOverflowMenu({ tx, locked, onEdit, onDelete }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const editItemRef = useRef(null);
  const deleteItemRef = useRef(null);
  const pendingFocusTargetRef = useRef("first");

  const menuId = `tx-card-menu-${tx.id}`;

  useEffect(() => {
    if (locked && open) setOpen(false);
  }, [locked, open]);

  useEffect(() => {
    if (!open) return undefined;
    if (pendingFocusTargetRef.current === "last") {
      deleteItemRef.current?.focus();
    } else {
      editItemRef.current?.focus();
    }
    function handlePointerDown(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function openMenu(focusTarget = "first") {
    if (locked) return;
    pendingFocusTargetRef.current = focusTarget;
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setOpenUpward(window.innerHeight - rect.bottom < 180);
    }
    setOpen(true);
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={locked}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={
          locked
            ? t("transactions.actionsLockedFor", { description: tx.description })
            : t("transactions.moreActionsFor", { description: tx.description })
        }
        onClick={() => (open ? setOpen(false) : openMenu("first"))}
        className="min-h-[44px] min-w-[44px] rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
      >
        <MoreVertical className="h-4 w-4" aria-hidden="true" />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          className={`absolute right-0 w-44 rounded-xl bg-white border border-slate-200 shadow-lg py-1 z-40 ${
            openUpward ? "bottom-full mb-1.5" : "top-full mt-1.5"
          }`}
        >
          <button
            ref={editItemRef}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onEdit(tx);
            }}
            className="w-full min-h-[44px] px-3.5 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-50 focus:bg-slate-100 focus:outline-none inline-flex items-center gap-2.5"
          >
            <Pencil className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
            <span>{t("common.edit")}</span>
          </button>
          <button
            ref={deleteItemRef}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onDelete(tx);
            }}
            className="w-full min-h-[44px] px-3.5 py-2 text-left text-sm font-medium text-red-600 hover:bg-red-50 focus:bg-red-50 focus:outline-none inline-flex items-center gap-2.5"
          >
            <Trash2 className="h-4 w-4 text-red-600 shrink-0" aria-hidden="true" />
            <span>{t("common.delete")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

export default function TransactionCardList({
  transactions,
  locked = false,
  onView,
  onEdit,
  onDelete,
}) {
  const { t, formatMoney, formatTime } = useI18n();

  return (
    <div className="lg:hidden space-y-2">
      {transactions.map((tx) => {
        const cls = resolveTransactionClassification(tx);
        const isVoided = tx.status === "Voided";
        const isCredit = Boolean(cls.isCredit);
        const { signedAmountValue, isUnknown, tone } = getSignedAmountSpec(tx);
        const signedAmount = formatMoney(signedAmountValue, { signed: !isUnknown });

        return (
          <article
            key={tx.id}
            className={`relative focus-within:z-30 rounded-2xl border border-slate-200 px-3.5 py-3 shadow-xs space-y-1.5 ${
              cls.isCashMovement
                ? "bg-slate-50/55 border-l-4 border-l-slate-400"
                : "bg-white"
            }`}
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() => onView(tx)}
                  className={`text-left text-sm font-semibold hover:text-brand-blue rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue leading-snug line-clamp-2 break-words ${
                    isVoided ? "text-slate-400 line-through" : "text-slate-900"
                  }`}
                >
                  {tx.description}
                </button>
                {tx.customer_name && (
                  <p className="text-xs text-slate-500">{tx.customer_name}</p>
                )}
              </div>
              <span
                className={`text-sm font-bold whitespace-nowrap shrink-0 tabular-nums leading-snug ${getAmountTextClass(
                  tone,
                  isVoided
                )}`}
              >
                {signedAmount}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-600">
                <span className="tabular-nums whitespace-nowrap">
                  {formatTime(tx.transaction_time)}
                </span>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <TypeLabel entry={tx} compact />
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <PaymentInline method={tx.payment_method} />
                {isVoided && <StatusBadge status="Voided" />}
              </div>

              <div className="shrink-0 flex items-center gap-1">
                <button
                  type="button"
                  aria-label={t("transactions.viewDetailsFor", { description: tx.description })}
                  onClick={() => onView(tx)}
                  className="min-h-[44px] px-2.5 rounded-xl text-xs font-semibold text-brand-blue hover:bg-blue-50/80 inline-flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                >
                  <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t("common.details")}</span>
                </button>
                {!isCredit && (
                  <TransactionOverflowMenu
                    tx={tx}
                    locked={locked}
                    onEdit={onEdit}
                    onDelete={onDelete}
                  />
                )}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}

import { useRef } from "react";
import { AlertTriangle, Check, CheckCircle2, Printer, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useI18n } from "../../context/I18nContext";
import { useModalAccessibility } from "../../hooks/useModalAccessibility";
import { computeCreditPaymentBreakdown } from "../../utils/creditMath";

function DifferenceBadge({ status, t }) {
  if (status === "shortfall") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-red-200/80 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700">
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{t("closing.shortfall")}</span>
      </span>
    );
  }
  if (status === "overage") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-200/80 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{t("closing.overage")}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200/80 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
      <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{t("closing.balanced")}</span>
    </span>
  );
}

export default function ClosingSummaryModal({ open, closing, onClose, onRequestReopen }) {
  const { user } = useAuth();
  const { t, formatDate, formatMoney } = useI18n();
  const formatBusinessDate = formatDate;
  const formatCurrency = formatMoney;
  const navigate = useNavigate();
  const containerRef = useRef(null);
  const backBtnRef = useRef(null);
  const isOpen = Boolean(open && closing);

  useModalAccessibility({
    isOpen,
    onClose,
    containerRef,
    initialFocusRef: backBtnRef,
  });

  if (!isOpen) return null;

  const isShortfall = closing.difference_status === "shortfall";
  const isOverage = closing.difference_status === "overage";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="closing-summary-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={containerRef}
        tabIndex={-1}
        className="w-full max-w-[460px] rounded-2xl bg-white border border-slate-200 shadow-xl p-6 my-auto space-y-5 focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Check className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="closing-summary-title" className="text-lg font-bold text-slate-900">
                {t("closing.summaryModalTitle")}
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                {formatBusinessDate(closing.business_date)}
                {user?.store_name ? ` · ${user.store_name}` : ""}
                {user?.full_name ? ` · ${user.full_name}` : ""}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label={t("closing.closeSummaryAria")}
            onClick={onClose}
            className="text-slate-500 hover:text-slate-700 p-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <dl className="space-y-2.5 text-sm">
          <div className="flex items-center justify-between">
            <dt className="text-slate-600">{t("closing.openingCash")}</dt>
            <dd className="font-medium text-slate-900">{formatCurrency(closing.opening_cash)}</dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-slate-600">{t("closing.cashIncome")}</dt>
            <dd className="font-medium text-emerald-700">
              + {formatCurrency(closing.cash_income)}
            </dd>
          </div>
          {!/^0+(?:\.0+)?$/.test(String(closing.credit_initial_cash ?? "0.00")) && (
            <div className="flex items-center justify-between">
              <dt className="text-slate-600">{t("closing.creditInitialCash")}</dt>
              <dd className="font-medium text-emerald-700">
                + {formatCurrency(closing.credit_initial_cash)}
              </dd>
            </div>
          )}
          {!/^0+(?:\.0+)?$/.test(String(closing.credit_repayments_cash ?? "0.00")) && (
            <div className="flex items-center justify-between">
              <dt className="text-slate-600">{t("closing.creditRepaymentsCash")}</dt>
              <dd className="font-medium text-emerald-700">
                + {formatCurrency(closing.credit_repayments_cash)}
              </dd>
            </div>
          )}
          <div className="flex items-center justify-between">
            <dt className="text-slate-600">{t("closing.cashExpenses")}</dt>
            <dd className="font-medium text-red-600">
              − {formatCurrency(closing.cash_expenses)}
            </dd>
          </div>
          {(() => {
            const isNonZero = (val) =>
              val !== undefined &&
              val !== null &&
              !/^0+(?:\.0+)?$/.test(String(val).trim());
            const bw = closing.bank_withdrawals ?? "0.00";
            const oc = closing.owner_contributions ?? "0.00";
            const bd = closing.bank_deposits ?? "0.00";
            const ow = closing.owner_withdrawals ?? "0.00";
            if (![bw, oc, bd, ow].some(isNonZero)) return null;
            return (
              <>
                {isNonZero(bw) && (
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-600">{t("closing.bankWithdrawals")}</dt>
                    <dd className="font-medium text-teal-700">+ {formatCurrency(bw)}</dd>
                  </div>
                )}
                {isNonZero(oc) && (
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-600">{t("closing.ownerContributions")}</dt>
                    <dd className="font-medium text-teal-700">+ {formatCurrency(oc)}</dd>
                  </div>
                )}
                {isNonZero(bd) && (
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-600">{t("closing.bankDeposits")}</dt>
                    <dd className="font-medium text-amber-800">− {formatCurrency(bd)}</dd>
                  </div>
                )}
                {isNonZero(ow) && (
                  <div className="flex items-center justify-between">
                    <dt className="text-slate-600">{t("closing.ownerWithdrawals")}</dt>
                    <dd className="font-medium text-amber-800">− {formatCurrency(ow)}</dd>
                  </div>
                )}
              </>
            );
          })()}

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
            <dt className="font-semibold text-slate-900">{t("closing.expectedCash")}</dt>
            <dd className="font-bold text-slate-900">{formatCurrency(closing.expected_cash)}</dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="font-semibold text-slate-900">{t("closing.countedPhysicalCash")}</dt>
            <dd className="font-bold text-slate-900">{formatCurrency(closing.counted_cash)}</dd>
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
            <dt className="font-semibold text-slate-900">{t("closing.difference")}</dt>
            <dd className="flex items-center gap-2">
              <DifferenceBadge status={closing.difference_status} t={t} />
              <span
                className={`text-base font-bold tabular-nums ${
                  isShortfall
                    ? "text-red-600"
                    : isOverage
                      ? "text-amber-800"
                      : "text-slate-900"
                }`}
              >
                {formatCurrency(closing.difference, { signed: true })}
              </span>
            </dd>
          </div>
        </dl>

        <div className="rounded-xl bg-blue-50 border border-blue-100 px-3.5 py-2.5 text-xs text-brand-navy space-y-1">
          <p className="font-medium">
            {t("closing.digitalInfoBody", {
              cardIn: formatCurrency(closing.card_income),
              cardOut: formatCurrency(closing.card_expenses),
              momoIn: formatCurrency(closing.mobile_money_income),
              momoOut: formatCurrency(closing.mobile_money_expenses),
            })}
          </p>
          {closing.credit_metrics_available === false ? (
            <p className="text-slate-600 italic">{t("closing.legacySnapshotNote")}</p>
          ) : (() => {
            const cb = computeCreditPaymentBreakdown(closing);
            return (
              <p className="text-slate-600">
                {t("closing.creditInfoLine", {
                  issued: formatCurrency(cb.issued),
                  paidAtSale: formatCurrency(cb.paidAtSale),
                  unpaid: formatCurrency(cb.unpaidAtSale),
                  repaid: formatCurrency(cb.totalPayments),
                  laterRepaid: formatCurrency(cb.laterRepayments),
                  cashRepaid: formatCurrency(cb.cashRepaid),
                  digitalRepaid: formatCurrency(cb.digitalRepaid),
                  date: formatBusinessDate(closing.business_date),
                  outstanding: formatCurrency(closing.outstanding_credit_as_of_date ?? "0.00"),
                })}
              </p>
            );
          })()}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors inline-flex items-center gap-1.5"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>{t("common.print")}</span>
          </button>
          <button
            type="button"
            onClick={onRequestReopen}
            className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
          >
            {t("closing.reopenDay")}
          </button>
          <button
            ref={backBtnRef}
            type="button"
            onClick={() => {
              onClose();
              navigate("/");
            }}
            className="rounded-xl bg-brand-blue hover:bg-brand-blueHover px-5 py-2.5 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors"
          >
            {t("closing.backToDashboard")}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Download,
  Pencil,
  Plus,
} from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { creditApi } from "../api/creditApi";
import { exportsApi } from "../api/exportsApi";
import { PaymentMethodBadge } from "../components/common/Badge";
import KpiCard from "../components/common/KpiCard";
import { ErrorState, LoadingState } from "../components/common/StateFeedback";
import CreditSaleDetailModal from "../components/credit/CreditSaleDetailModal";
import CustomerFormModal from "../components/credit/CustomerFormModal";
import RepaymentModal from "../components/credit/RepaymentModal";
import AppShell from "../components/layout/AppShell";
import TransactionModal from "../components/transactions/TransactionModal";
import UnresolvedTransactionBanner from "../components/transactions/UnresolvedTransactionBanner";
import { useAuth } from "../context/AuthContext";
import { useBusinessDate } from "../context/DateContext";
import { useI18n } from "../context/I18nContext";
import { useTransactionEntry } from "../hooks/useTransactionEntry";

export default function CustomerDetailPage() {
  const { user } = useAuth();
  const { customerId } = useParams();
  const { businessDate } = useBusinessDate();
  const { t, tError, formatDate, formatMoney, formatTime } = useI18n();

  const [detail, setDetail] = useState(null);
  const [settledKey, setSettledKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editCustomerOpen, setEditCustomerOpen] = useState(false);
  const [newCreditSaleOpen, setNewCreditSaleOpen] = useState(false);
  const [repaySale, setRepaySale] = useState(null);
  const [selectedSale, setSelectedSale] = useState(null);
  const [exporting, setExporting] = useState(false);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const abortRef = useRef(null);
  const activeDateRef = useRef(businessDate);
  const activeCustomerRef = useRef(customerId);
  const activeUserRef = useRef(user?.id ?? null);
  activeDateRef.current = businessDate;
  activeCustomerRef.current = customerId;
  activeUserRef.current = user?.id ?? null;
  const currentKey = `${customerId}:${businessDate}:${user?.id ?? ""}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const loadDetail = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqSeq = ++seqRef.current;
    const reqDate = businessDate;
    const reqCust = customerId;
    const reqUser = user?.id ?? null;
    const reqKey = `${reqCust}:${reqDate}:${reqUser ?? ""}`;

    setLoading(true);
    setError("");
    try {
      const data = await creditApi.getCustomerDetail(reqCust, { as_of: reqDate }, { signal: controller.signal });
      if (
        !mountedRef.current ||
        reqSeq !== seqRef.current ||
        reqDate !== activeDateRef.current ||
        reqCust !== activeCustomerRef.current ||
        reqUser !== activeUserRef.current
      ) {
        return;
      }
      setDetail(data);
      setSettledKey(reqKey);
      setSelectedSale((prev) => {
        if (!prev) return null;
        return data.credit_sales.find((s) => s.id === prev.id) || null;
      });
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (
        !mountedRef.current ||
        reqSeq !== seqRef.current ||
        reqDate !== activeDateRef.current ||
        reqCust !== activeCustomerRef.current ||
        reqUser !== activeUserRef.current
      ) {
        return;
      }
      setDetail(null);
      setError(tError(err, "credit.loadFailed"));
    } finally {
      if (
        mountedRef.current &&
        reqSeq === seqRef.current &&
        reqDate === activeDateRef.current &&
        reqCust === activeCustomerRef.current &&
        reqUser === activeUserRef.current
      ) {
        setLoading(false);
      }
    }
  }, [customerId, businessDate, user?.id, tError]);

  useEffect(() => {
    setDetail(null);
    setRepaySale(null);
    setSelectedSale(null);
    setError("");
    loadDetail();
    return () => abortRef.current?.abort();
  }, [loadDetail]);

  const isTransitioning = settledKey !== currentKey;
  const activeDetail = isTransitioning ? null : detail;
  const activeLoading = loading || isTransitioning;

  const entry = useTransactionEntry({
    onRefreshCurrentDate: loadDetail,
  });

  async function handleUpdateCustomer(payload) {
    await creditApi.updateCustomer(customerId, payload, { as_of: businessDate });
    await loadDetail();
  }

  async function handleExportCustomerCsv(view) {
    setExporting(true);
    try {
      await exportsApi.exportCreditCsv({
        view,
        customer_id: customerId,
        as_of: businessDate,
      });
    } catch (err) {
      setError(tError(err, "errors.exportFailed"));
    } finally {
      setExporting(false);
    }
  }

  const cust = activeDetail?.customer;
  const sales = activeDetail?.credit_sales || [];
  const repayments = activeDetail?.repayments || [];
  const firstOpenSale = sales.find((s) => s.status === "active" && Number(s.outstanding_amount) > 0);

  const statusBadgeMap = {
    voided: "bg-slate-100 text-slate-600 border-slate-200",
    settled: "bg-emerald-50 text-emerald-700 border-emerald-200",
    overdue: "bg-red-50 text-red-700 border-red-200",
    partial: "bg-blue-50 text-brand-navy border-blue-200",
    unpaid: "bg-amber-50 text-amber-900 border-amber-200",
  };
  const statusLabelKeyMap = {
    voided: "credit.statusBadgeVoided",
    settled: "credit.statusBadgeSettled",
    overdue: "credit.statusBadgeOverdue",
    partial: "credit.statusBadgePartial",
    unpaid: "credit.statusBadgeUnpaid",
  };

  return (
    <AppShell title={cust?.name || t("credit.customerDetailsTitle")}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/credit"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>{t("credit.backToCredit")}</span>
          </Link>

          {cust && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setEditCustomerOpen(true)}
                className="min-h-[38px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("credit.editCustomer")}</span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => handleExportCustomerCsv("sales")}
                className="min-h-[38px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("common.exportCsv")}</span>
              </button>
              {firstOpenSale && (
                <button
                  type="button"
                  onClick={() => setRepaySale(firstOpenSale)}
                  className="min-h-[38px] rounded-xl border border-brand-blue bg-white hover:bg-blue-50 px-3.5 py-1.5 text-xs font-semibold text-brand-blue"
                >
                  {t("credit.recordRepayment")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setNewCreditSaleOpen(true)}
                className="min-h-[38px] rounded-xl bg-brand-blue hover:bg-brand-blueHover px-3.5 py-1.5 text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("credit.newCreditSale")}</span>
              </button>
            </div>
          )}
        </div>

        <UnresolvedTransactionBanner
          attempt={entry.unresolvedTxAttempt}
          refreshLabel={t("common.refresh")}
          onRefresh={() => loadDetail()}
          onReviewAndRetry={entry.openResolveModal}
          onDismiss={() => entry.clearUnresolvedTxAttempt()}
        />

        {notice && (
          <div role="status" aria-live="polite" className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex items-center justify-between gap-2 text-sm text-emerald-900">
            <span className="inline-flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
              {notice}
            </span>
            <button type="button" onClick={() => setNotice("")} className="text-xs font-semibold text-emerald-800 hover:underline">
              {t("common.dismiss")}
            </button>
          </div>
        )}

        {activeLoading ? (
          <LoadingState message={t("credit.loading")} />
        ) : error ? (
          <ErrorState title={t("dashboard.loadFailedTitle")} description={error} onRetry={loadDetail} />
        ) : (
          cust && (
            <>
              <div className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <h2 className="text-lg font-bold text-brand-navy break-words">{cust.name}</h2>
                  {cust.phone && <p className="text-sm text-slate-600">{cust.phone}</p>}
                  {cust.notes && <p className="text-xs text-slate-500 max-w-xl break-words">{cust.notes}</p>}
                </div>
                {Number(cust.overdue_amount) > 0 && (
                  <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2 text-xs font-semibold text-red-700 inline-flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {t("credit.kpiOverdueSub", {
                        amount: formatMoney(cust.overdue_amount),
                        count: cust.overdue_count,
                      })}
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                <KpiCard
                  highlight
                  title={t("credit.currentBalance")}
                  value={formatMoney(cust.outstanding_balance)}
                  icon={AlertTriangle}
                  iconBgClass={
                    Number(cust.outstanding_balance) > 0
                      ? "bg-amber-50 text-amber-800"
                      : "bg-emerald-50 text-emerald-700"
                  }
                />
                <KpiCard
                  title={t("credit.asOfBalance", { date: formatDate(businessDate) })}
                  value={formatMoney(cust.as_of_outstanding)}
                  icon={CheckCircle2}
                  iconBgClass="bg-blue-50 text-brand-blue"
                />
                <KpiCard
                  title={t("credit.totalCreditSales")}
                  value={formatMoney(cust.total_credit_sales)}
                  icon={Plus}
                  iconBgClass="bg-slate-100 text-slate-700"
                />
                <KpiCard
                  title={t("credit.totalRepaid")}
                  value={formatMoney(cust.total_repaid)}
                  icon={CheckCircle2}
                  iconBgClass="bg-emerald-50 text-emerald-700"
                  valueClass="text-emerald-700"
                />
              </div>

              {/* Credit Sales History */}
              <section className="rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-xs">
                <div className="px-4 sm:px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-brand-navy">
                    {t("credit.creditSalesHistory")}
                  </h3>
                </div>
                {sales.length === 0 ? (
                  <p className="p-6 text-sm text-slate-500 text-center">{t("credit.noSalesYet")}</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {sales.map((sale) => (
                      <div key={sale.id} className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedSale(sale)}
                              className={`text-sm font-semibold text-left hover:text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue ${
                                sale.status === "voided" ? "text-slate-400 line-through" : "text-slate-900"
                              }`}
                            >
                              {sale.description}
                            </button>
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold ${
                                statusBadgeMap[sale.payment_status] || statusBadgeMap.unpaid
                              }`}
                            >
                              {t(statusLabelKeyMap[sale.payment_status] || "credit.statusBadgeUnpaid")}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600">
                            {formatDate(sale.business_date)} · {t("credit.dueDate")}:{" "}
                            {sale.due_date ? formatDate(sale.due_date) : t("credit.noDueDate")}
                          </p>
                          <p className="text-xs text-slate-700 tabular-nums">
                            {t("credit.saleAmount")}: <strong>{formatMoney(sale.original_amount)}</strong> ·{" "}
                            {t("credit.totalRepaid")}: <strong className="text-emerald-700">{formatMoney(sale.paid_amount)}</strong> ·{" "}
                            {t("credit.remainingBalance")}: <strong className="text-amber-800">{formatMoney(sale.outstanding_amount)}</strong>
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setSelectedSale(sale)}
                            className="min-h-[38px] rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            {t("common.details")}
                          </button>
                          {sale.status === "active" && Number(sale.outstanding_amount) > 0 && (
                            <button
                              type="button"
                              onClick={() => setRepaySale(sale)}
                              className="min-h-[38px] rounded-xl bg-brand-blue hover:bg-brand-blueHover px-3.5 py-1.5 text-xs font-semibold text-white"
                            >
                              {t("credit.recordRepayment")}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Repayment History */}
              <section className="rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-xs">
                <div className="px-4 sm:px-6 py-4 border-b border-slate-100">
                  <h3 className="text-base font-semibold text-brand-navy">
                    {t("credit.repaymentHistory")}
                  </h3>
                </div>
                {repayments.length === 0 ? (
                  <p className="p-6 text-sm text-slate-500 text-center">{t("credit.noRepaymentsYet")}</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {repayments.map((rep) => {
                      const repVoided = rep.status === "voided";
                      return (
                        <div key={rep.id} className="px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-medium text-slate-900 break-words">
                                {rep.description}
                              </span>
                              <PaymentMethodBadge method={rep.payment_method} />
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                                {rep.is_initial_payment
                                  ? t("credit.initialPaymentBadge")
                                  : t("credit.subsequentPaymentBadge")}
                              </span>
                              {repVoided && (
                                <span className="inline-flex items-center gap-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                  <Ban className="h-2.5 w-2.5" aria-hidden="true" />
                                  {t("credit.statusBadgeVoided")}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500">
                              {formatDate(rep.business_date)} · {formatTime(rep.transaction_time)}
                            </p>
                          </div>
                          <span
                            className={`text-sm font-bold tabular-nums whitespace-nowrap ${
                              repVoided ? "text-slate-400 line-through" : "text-emerald-700"
                            }`}
                          >
                            +{formatMoney(rep.amount)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )
        )}
      </div>

      <CustomerFormModal
        open={editCustomerOpen}
        initialCustomer={cust}
        onClose={() => setEditCustomerOpen(false)}
        onSave={handleUpdateCustomer}
      />

      <RepaymentModal
        open={Boolean(repaySale)}
        sale={repaySale}
        defaultBusinessDate={businessDate}
        onClose={() => setRepaySale(null)}
        onRecorded={async (created) => {
          setNotice(
            t("credit.repaymentRecorded", {
              amount: formatMoney(created.amount),
              customer: created.customer_name,
            })
          );
          await loadDetail();
        }}
      />

      <CreditSaleDetailModal
        open={Boolean(selectedSale)}
        sale={selectedSale}
        onClose={() => setSelectedSale(null)}
        onUpdated={async (_updated, msg) => {
          if (msg) setNotice(msg);
          await loadDetail();
        }}
        onRequestRepayment={(sale) => {
          setSelectedSale(null);
          setRepaySale(sale);
        }}
      />

      <TransactionModal
        open={newCreditSaleOpen || (entry.modalOpen && entry.resolvingUnresolved)}
        unresolvedAttempt={entry.resolvingUnresolved ? entry.unresolvedTxAttempt : null}
        defaultBusinessDate={businessDate}
        defaultCreditMode={!entry.resolvingUnresolved}
        defaultCustomerId={cust ? String(cust.id) : ""}
        onClose={() => {
          setNewCreditSaleOpen(false);
          entry.closeModal();
        }}
        onSave={entry.handleSaveTransaction}
        onCreditSaved={async () => {
          await loadDetail();
        }}
        onPreserveUnresolvedAttempt={entry.setUnresolvedTxAttemptForUser}
        onClearUnresolvedAttempt={entry.clearUnresolvedTxAttempt}
        onReviewLedger={entry.handleReviewLedger}
      />
    </AppShell>
  );
}

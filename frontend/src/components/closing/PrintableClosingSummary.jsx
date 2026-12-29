import { useAuth } from "../../context/AuthContext";
import { useI18n } from "../../context/I18nContext";
import { computeCreditPaymentBreakdown } from "../../utils/creditMath";
import { getLocalIsoDate } from "../../utils/formatters";

/**
 * Monochrome-safe A4 printable daily closing summary rendered exclusively in @media print.
 */
export default function PrintableClosingSummary({ closing, summary = null }) {
  const { user } = useAuth();
  const { t, formatDate, formatMoney } = useI18n();

  if (!closing) return null;

  const isClosed = closing.status === "closed";
  const statusLabel = isClosed ? t("common.closed") : t("common.provisional");
  const diffStatusLabel =
    closing.difference_status === "shortfall"
      ? t("closing.shortfall")
      : closing.difference_status === "overage"
        ? t("closing.overage")
        : closing.difference_status === "balanced"
          ? t("closing.balanced")
          : "—";

  const creditInitialCash = closing.credit_initial_cash ?? "0.00";
  const creditRepayCash = closing.credit_repayments_cash ?? "0.00";
  const creditDigitalTotal = closing.total_digital_received ?? "0.00";
  const cb = computeCreditPaymentBreakdown(closing);

  return (
    <article className="print-only-summary text-black font-sans space-y-5">
      <header className="print-keep-header border-b-2 border-black pb-3 flex items-start justify-between gap-4">
        <div>
          <p className="text-lg font-bold tracking-tight">{t("common.appName")}</p>
          <h1 className="text-xl font-bold mt-0.5">{t("print.reportTitle")}</h1>
        </div>
        <div className="text-right text-xs space-y-0.5">
          <p>
            <strong>{t("print.businessName")}:</strong> {user?.store_name || "—"}
          </p>
          <p>
            <strong>{t("print.ownerName")}:</strong> {user?.full_name || "—"}
          </p>
          <p>
            <strong>{t("print.businessDate")}:</strong> {formatDate(closing.business_date)}
          </p>
          <p>
            <strong>{t("print.closingStatus")}:</strong> {statusLabel}
          </p>
        </div>
      </header>

      <div className={`border px-3 py-2 text-xs font-bold ${isClosed ? "border-black" : "border-black border-dashed"}`}>
        {isClosed ? t("print.closedBanner") : t("print.provisionalBanner")}
      </div>

      {summary && (
        <section className="print-avoid-break space-y-2">
          <h2 className="text-sm font-bold border-b border-black pb-1">
            {t("print.sectionOperating")}
          </h2>
          <table className="w-full text-xs border-collapse">
            <tbody>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.operatingIncome")}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums">
                  {formatMoney(summary.total_income)}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.operatingExpenses")}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums">
                  {formatMoney(summary.total_expenses)}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 font-bold">{t("print.netMovement")}</td>
                <td className="py-1.5 text-right font-bold tabular-nums">
                  {formatMoney(summary.net_movement, { signed: true })}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      )}

      <section className="print-avoid-break space-y-2">
        <h2 className="text-sm font-bold border-b border-black pb-1">
          {t("print.sectionDrawer")}
        </h2>
        <table className="w-full text-xs border-collapse">
          <tbody>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.openingCash")}</td>
              <td className="py-1.5 text-right tabular-nums">
                {closing.opening_cash !== null ? formatMoney(closing.opening_cash) : t("common.notSet")}
              </td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.cashIncome")}</td>
              <td className="py-1.5 text-right tabular-nums">+{formatMoney(closing.cash_income)}</td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.creditInitialCash")}</td>
              <td className="py-1.5 text-right tabular-nums">+{formatMoney(creditInitialCash)}</td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.creditRepaymentsCash")}</td>
              <td className="py-1.5 text-right tabular-nums">+{formatMoney(creditRepayCash)}</td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.cashExpenses")}</td>
              <td className="py-1.5 text-right tabular-nums">−{formatMoney(closing.cash_expenses)}</td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.bankWithdrawals")}</td>
              <td className="py-1.5 text-right tabular-nums">+{formatMoney(closing.bank_withdrawals)}</td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.ownerContributions")}</td>
              <td className="py-1.5 text-right tabular-nums">+{formatMoney(closing.owner_contributions)}</td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.bankDeposits")}</td>
              <td className="py-1.5 text-right tabular-nums">−{formatMoney(closing.bank_deposits)}</td>
            </tr>
            <tr className="border-b border-gray-300">
              <td className="py-1.5">{t("closing.ownerWithdrawals")}</td>
              <td className="py-1.5 text-right tabular-nums">−{formatMoney(closing.owner_withdrawals)}</td>
            </tr>
            <tr className="border-b border-black font-bold">
              <td className="py-1.5">{t("closing.expectedCash")}</td>
              <td className="py-1.5 text-right tabular-nums">
                {closing.expected_cash !== null ? formatMoney(closing.expected_cash) : "—"}
              </td>
            </tr>
            <tr className="border-b border-gray-300 font-bold">
              <td className="py-1.5">{t("closing.countedPhysicalCash")}</td>
              <td className="py-1.5 text-right tabular-nums">
                {closing.counted_cash !== null ? formatMoney(closing.counted_cash) : t("closing.notCounted")}
              </td>
            </tr>
            <tr className="font-bold">
              <td className="py-1.5">
                {t("closing.difference")} ({diffStatusLabel})
              </td>
              <td className="py-1.5 text-right tabular-nums">
                {closing.difference !== null
                  ? formatMoney(closing.difference, { signed: true })
                  : "—"}
              </td>
            </tr>
          </tbody>
        </table>
        <p className="text-[10px] text-gray-700 pt-1">{t("closing.equationFootnote")}</p>
      </section>

      <section className="print-avoid-break space-y-2">
        <h2 className="text-sm font-bold border-b border-black pb-1">
          {t("print.sectionCredit")}
        </h2>
        {closing.credit_metrics_available === false ? (
          <p className="text-xs italic">{t("closing.legacySnapshotNote")}</p>
        ) : (
          <table className="w-full text-xs border-collapse">
            <tbody>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.cashReceived")}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(closing.total_cash_received ?? "0.00")}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.digitalReceived")}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(creditDigitalTotal)}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.creditIssued")}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(cb.issued)}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.paidAtSale")}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(cb.paidAtSale)}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.unpaidAtSale")}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(cb.unpaidAtSale)}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.laterRepayments")}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(cb.laterRepayments)}
                </td>
              </tr>
              <tr className="border-b border-gray-300">
                <td className="py-1.5">{t("print.creditRepayments")}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(cb.totalPayments)}
                </td>
              </tr>
              <tr className="font-bold">
                <td className="py-1.5">
                  {t("print.outstandingAsOf", { date: formatDate(closing.business_date) })}
                </td>
                <td className="py-1.5 text-right tabular-nums">
                  {formatMoney(closing.outstanding_credit_as_of_date ?? "0.00")}
                </td>
              </tr>
            </tbody>
          </table>
        )}
      </section>

      <footer className="print-avoid-break border-t border-black pt-3 text-[10px] space-y-1">
        <p>{t("print.disclaimer")}</p>
        <p>
          {t("print.generatedOn", { date: formatDate(getLocalIsoDate()) })}
          {closing.closed_at ? ` · ${t("print.closedAt")}: ${closing.closed_at}` : ""}
        </p>
      </footer>
    </article>
  );
}

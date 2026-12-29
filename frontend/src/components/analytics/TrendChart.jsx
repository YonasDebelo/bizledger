import { useMemo, useState } from "react";
import { useI18n } from "../../context/I18nContext";
import { formatShortAxisDate, toChartMagnitude } from "../../utils/analyticsDisplay";

export default function TrendChart({ series = [], rangeDays = 7 }) {
  const { t, formatDate, formatMoney } = useI18n();
  const [selectedIndex, setSelectedIndex] = useState(null);
  const [showTable, setShowTable] = useState(false);

  const hasAnyData = useMemo(
    () =>
      series.some(
        (p) =>
          toChartMagnitude(p.operating_income) > 0 ||
          toChartMagnitude(p.operating_expenses) > 0
      ),
    [series]
  );

  const maxValue = useMemo(() => {
    let max = 0;
    for (const p of series) {
      max = Math.max(
        max,
        toChartMagnitude(p.operating_income),
        toChartMagnitude(p.operating_expenses)
      );
    }
    return max > 0 ? max : 100;
  }, [series]);

  if (!hasAnyData) {
    return (
      <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 text-center space-y-2">
        <h2 className="text-base font-semibold text-brand-navy">
          {t("analytics.trendChartTitle")}
        </h2>
        <p className="text-sm text-slate-500">
          {t("analytics.noChartData", { days: rangeDays })}
        </p>
      </section>
    );
  }

  const width = 680;
  const height = 220;
  const padLeft = 64;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const groupW = plotW / Math.max(series.length, 1);
  const barGap = rangeDays === 30 ? 1 : 3;
  const barW = Math.max(2, Math.min(20, (groupW - barGap - 4) / 2));
  const labelEvery = rangeDays === 30 ? 5 : 1;
  const activePoint =
    selectedIndex !== null && series[selectedIndex] ? series[selectedIndex] : null;

  const yTicks = [0, 0.5, 1].map((frac) => ({
    y: padTop + plotH - frac * plotH,
    label:
      frac === 0
        ? "0"
        : Math.round(maxValue * frac).toLocaleString("en-US"),
  }));

  return (
    <section className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-6 shadow-xs space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-brand-navy">
            {t("analytics.trendChartTitle")}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {t("analytics.trendChartSubtitle", { days: rangeDays })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600" aria-hidden="true" />
            {t("analytics.operatingIncome")}
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
            <span className="h-2.5 w-2.5 rounded-sm bg-red-500" aria-hidden="true" />
            {t("analytics.operatingExpenses")}
          </span>
        </div>
      </div>

      {/* Live readout for hover / keyboard inspection */}
      <div
        role="status"
        aria-live="polite"
        className="min-h-[36px] rounded-xl bg-slate-50 border border-slate-100 px-3 py-1.5 text-xs flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-700"
      >
        {activePoint ? (
          <>
            <strong className="text-brand-navy">{formatDate(activePoint.business_date)}</strong>
            <span>
              {t("analytics.colIncome")}:{" "}
              <strong className="text-emerald-700 tabular-nums">
                {formatMoney(activePoint.operating_income)}
              </strong>
            </span>
            <span>
              {t("analytics.colExpenses")}:{" "}
              <strong className="text-red-600 tabular-nums">
                {formatMoney(activePoint.operating_expenses)}
              </strong>
            </span>
            <span>
              {t("analytics.colCollected")}:{" "}
              <strong className="tabular-nums">{formatMoney(activePoint.money_received)}</strong>
            </span>
            {activePoint.is_provisional && (
              <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-brand-navy">
                {t("common.provisional")}
              </span>
            )}
          </>
        ) : (
          <span className="text-slate-500">{formatDate(series[0]?.business_date)} – {formatDate(series[series.length - 1]?.business_date)}</span>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={t("analytics.trendChartAria", { days: rangeDays })}
          className="w-full h-auto min-w-[320px] max-h-[260px]"
        >
          {/* Horizontal gridlines */}
          {yTicks.map((tick) => (
            <g key={tick.label}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={tick.y}
                y2={tick.y}
                stroke="#e2e8f0"
                strokeWidth="1"
              />
              <text
                x={padLeft - 8}
                y={tick.y + 4}
                textAnchor="end"
                fontSize="10"
                fill="#475569"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Paired daily bars */}
          {series.map((point, idx) => {
            const incVal = toChartMagnitude(point.operating_income);
            const expVal = toChartMagnitude(point.operating_expenses);
            const incH = incVal > 0 ? Math.max(2, (incVal / maxValue) * plotH) : 0;
            const expH = expVal > 0 ? Math.max(2, (expVal / maxValue) * plotH) : 0;
            const centerX = padLeft + idx * groupW + groupW / 2;
            const isSelected = selectedIndex === idx;
            const showLabel = idx % labelEvery === 0 || idx === series.length - 1;

            return (
              <g
                key={point.business_date}
                tabIndex={0}
                role="button"
                aria-label={`${formatDate(point.business_date)}: ${t("analytics.colIncome")} ${formatMoney(point.operating_income)}, ${t("analytics.colExpenses")} ${formatMoney(point.operating_expenses)}`}
                onMouseEnter={() => setSelectedIndex(idx)}
                onMouseLeave={() => setSelectedIndex(null)}
                onFocus={() => setSelectedIndex(idx)}
                onBlur={() => setSelectedIndex(null)}
                className="cursor-pointer focus:outline-none"
              >
                <rect
                  x={padLeft + idx * groupW}
                  y={padTop}
                  width={groupW}
                  height={plotH}
                  fill={isSelected ? "#eff6ff" : "transparent"}
                />
                {incH > 0 && (
                  <rect
                    x={centerX - barW - barGap / 2}
                    y={padTop + plotH - incH}
                    width={barW}
                    height={incH}
                    rx={Math.min(2, barW / 2)}
                    fill={point.is_provisional ? "#10b981" : "#059669"}
                  />
                )}
                {expH > 0 && (
                  <rect
                    x={centerX + barGap / 2}
                    y={padTop + plotH - expH}
                    width={barW}
                    height={expH}
                    rx={Math.min(2, barW / 2)}
                    fill={point.is_provisional ? "#f87171" : "#dc2626"}
                  />
                )}
                {showLabel && (
                  <text
                    x={centerX}
                    y={height - 10}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#475569"
                  >
                    {formatShortAxisDate(point.business_date)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          aria-expanded={showTable}
          onClick={() => setShowTable((prev) => !prev)}
          className="text-xs font-semibold text-brand-blue hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
        >
          {showTable ? t("analytics.hideDataTable") : t("analytics.showDataTable")}
        </button>
      </div>

      {showTable && (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <th className="py-2 px-3">{t("analytics.colDate")}</th>
                <th className="py-2 px-3 text-right">{t("analytics.colIncome")}</th>
                <th className="py-2 px-3 text-right">{t("analytics.colExpenses")}</th>
                <th className="py-2 px-3 text-right">{t("analytics.colCollected")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {series.map((p) => (
                <tr key={p.business_date}>
                  <td className="py-1.5 px-3 whitespace-nowrap">{formatDate(p.business_date)}</td>
                  <td className="py-1.5 px-3 text-right tabular-nums text-emerald-700">
                    {formatMoney(p.operating_income)}
                  </td>
                  <td className="py-1.5 px-3 text-right tabular-nums text-red-600">
                    {formatMoney(p.operating_expenses)}
                  </td>
                  <td className="py-1.5 px-3 text-right tabular-nums">
                    {formatMoney(p.money_received)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

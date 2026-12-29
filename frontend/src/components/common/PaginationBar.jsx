import { ChevronLeft, ChevronRight } from "lucide-react";
import { useI18n } from "../../context/I18nContext";

function buildPageNumbers(currentPage, totalPages) {
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
  return Array.from(pages)
    .filter((p) => p >= 1 && p <= totalPages)
    .sort((a, b) => a - b);
}

export default function PaginationBar({
  page,
  pageSize,
  total,
  totalPages,
  onPageChange,
  onPageSizeChange,
}) {
  const { t } = useI18n();
  if (total === 0) return null;

  const startItem = (page - 1) * pageSize + 1;
  const endItem = Math.min(page * pageSize, total);
  const pageNumbers = buildPageNumbers(page, totalPages);

  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-4">
      <p className="text-sm text-slate-600">
        {t("common.showingRange", { start: startItem, end: endItem, total })}
      </p>

      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5 sm:gap-3">
        <nav aria-label={t("common.paginationAria")} className="inline-flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-label={t("common.previousPage")}
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            className="min-h-[40px] min-w-[40px] sm:min-h-[36px] sm:min-w-[36px] rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-center justify-center"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          {pageNumbers.map((num, index) => {
            const prev = pageNumbers[index - 1];
            const showGap = prev !== undefined && num - prev > 1;
            return (
              <span key={num} className="inline-flex items-center gap-1.5">
                {showGap && <span className="px-1 text-slate-500 text-xs">...</span>}
                <button
                  type="button"
                  aria-current={num === page ? "page" : undefined}
                  aria-label={t("common.pageLabel", { page: num })}
                  onClick={() => onPageChange(num)}
                  className={`min-h-[40px] min-w-[40px] sm:min-h-[36px] sm:min-w-[36px] px-2 rounded-lg text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
                    num === page
                      ? "bg-brand-blue text-white"
                      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {num}
                </button>
              </span>
            );
          })}

          <button
            type="button"
            aria-label={t("common.nextPage")}
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            className="min-h-[40px] min-w-[40px] sm:min-h-[36px] sm:min-w-[36px] rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-center justify-center"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </nav>

        <select
          aria-label={t("common.itemsPerPageAria")}
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          className="min-h-[40px] sm:min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20"
        >
          <option value={8}>{t("common.perPage", { count: 8 })}</option>
          <option value={16}>{t("common.perPage", { count: 16 })}</option>
          <option value={25}>{t("common.perPage", { count: 25 })}</option>
        </select>
      </div>
    </div>
  );
}

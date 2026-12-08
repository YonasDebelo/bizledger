import { ChevronLeft, ChevronRight } from "lucide-react";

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
  if (total === 0) return null;

  const startItem = (page - 1) * pageSize + 1;
  const endItem = Math.min(page * pageSize, total);
  const pageNumbers = buildPageNumbers(page, totalPages);

  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-4">
      <p className="text-sm text-slate-500">
        Showing {startItem} to {endItem} of {total} {total === 1 ? "transaction" : "transactions"}
      </p>

      <div className="flex items-center justify-between sm:justify-end gap-3">
        <nav aria-label="Pagination" className="inline-flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            className="h-8 w-8 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-center justify-center"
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
                  aria-label={`Page ${num}`}
                  onClick={() => onPageChange(num)}
                  className={`h-8 min-w-[2rem] px-2 rounded-lg text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors ${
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
            aria-label="Next page"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            className="h-8 w-8 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue flex items-center justify-center"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </nav>

        <select
          aria-label="Transactions per page"
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 focus:outline-none focus:border-brand-blue"
        >
          <option value={8}>8 / page</option>
          <option value={16}>16 / page</option>
          <option value={25}>25 / page</option>
        </select>
      </div>
    </div>
  );
}

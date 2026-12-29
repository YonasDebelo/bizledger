export default function KpiCard({
  title,
  value,
  sublabel,
  icon: Icon,
  iconBgClass = "bg-emerald-50 text-emerald-600",
  valueClass = "text-slate-900",
  sublabelClass = "text-slate-600",
  highlight = false,
}) {
  return (
    <div
      className={`rounded-2xl bg-white p-3.5 sm:p-5 shadow-[0_1px_2px_rgba(15,29,64,0.04)] flex flex-col justify-between gap-2.5 sm:gap-3 min-w-0 ${
        highlight
          ? "border border-brand-blue/35 bg-blue-50/20"
          : "border border-slate-200/90"
      }`}
    >
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
        <div className={`h-7 w-7 sm:h-8 sm:w-8 rounded-lg flex items-center justify-center shrink-0 ${iconBgClass}`}>
          <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
        </div>
        <span className="text-xs sm:text-sm font-medium text-slate-600 leading-snug">{title}</span>
      </div>

      <div className="min-w-0">
        <p
          className={`text-base min-[380px]:text-lg sm:text-2xl font-bold tracking-tight tabular-nums break-normal ${valueClass}`}
        >
          {value}
        </p>
        <p
          className={`mt-1 text-[11px] sm:text-xs font-medium leading-4 ${
            sublabel ? sublabelClass : "hidden sm:block invisible"
          }`}
          aria-hidden={sublabel ? undefined : "true"}
        >
          {sublabel || "\u00A0"}
        </p>
      </div>
    </div>
  );
}

export default function KpiCard({
  title,
  value,
  sublabel,
  icon: Icon,
  iconBgClass = "bg-emerald-50 text-emerald-600",
  valueClass = "text-slate-900",
  sublabelClass = "text-slate-500",
}) {
  return (
    <div className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 shadow-xs flex flex-col justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <div className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${iconBgClass}`}>
          <Icon className="h-4 w-4" />
        </div>
        <span className="text-sm font-medium text-slate-600">{title}</span>
      </div>

      <div>
        <p className={`text-xl sm:text-2xl font-bold tracking-tight ${valueClass}`}>{value}</p>
        {sublabel && <p className={`mt-1 text-xs font-medium ${sublabelClass}`}>{sublabel}</p>}
      </div>
    </div>
  );
}

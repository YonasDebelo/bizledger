import { Banknote, Check, Clock, CreditCard, Smartphone, X } from "lucide-react";

export const PAYMENT_METHOD_LABELS = {
  cash: "Cash",
  card: "Card",
  mobile_money: "Mobile Money",
};

const CATEGORY_STYLES = {
  Sales: "bg-emerald-50 text-emerald-700",
  Supplies: "bg-amber-50 text-amber-800",
  Expenses: "bg-red-50 text-red-700",
  Utilities: "bg-sky-50 text-sky-700",
  Transport: "bg-indigo-50 text-indigo-700",
};

export function CategoryBadge({ category }) {
  const style = CATEGORY_STYLES[category] || "bg-slate-100 text-slate-700";
  return (
    <span className={`inline-flex items-center rounded-md px-2.5 py-0.5 text-xs font-medium ${style}`}>
      {category}
    </span>
  );
}

export function PaymentMethodBadge({ method }) {
  if (method === "cash") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
        <Banknote className="h-3.5 w-3.5" />
        <span>Cash</span>
      </span>
    );
  }
  if (method === "card") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
        <CreditCard className="h-3.5 w-3.5" />
        <span>Card</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-purple-50 px-2.5 py-0.5 text-xs font-medium text-purple-700">
      <Smartphone className="h-3.5 w-3.5" />
      <span>{PAYMENT_METHOD_LABELS[method] || method}</span>
    </span>
  );
}

export function TypeLabel({ type, asBadge = false }) {
  const isIncome = type === "income";
  if (asBadge) {
    return (
      <span
        className={`inline-flex items-center rounded-md px-2.5 py-0.5 text-xs font-medium ${
          isIncome ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
        }`}
      >
        {isIncome ? "Income" : "Expense"}
      </span>
    );
  }
  return (
    <span className={`text-sm font-medium ${isIncome ? "text-emerald-700" : "text-red-600"}`}>
      {isIncome ? "Income" : "Expense"}
    </span>
  );
}

export function StatusBadge({ status }) {
  if (status === "Pending") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
        <Clock className="h-3 w-3" aria-hidden="true" />
        <span>Pending</span>
      </span>
    );
  }
  if (status === "Failed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700">
        <X className="h-3 w-3" aria-hidden="true" />
        <span>Failed</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
      <Check className="h-3 w-3" />
      <span>Completed</span>
    </span>
  );
}

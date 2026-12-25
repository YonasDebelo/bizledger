import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Building2,
  Check,
  Clock,
  CreditCard,
  Smartphone,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import {
  ENTRY_KINDS,
  resolveTransactionClassification,
} from "../../utils/transactionClassification";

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
  "Cash movement": "bg-slate-100 text-slate-700",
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
        <Banknote className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Cash</span>
      </span>
    );
  }
  if (method === "card") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
        <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Card</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-purple-50 px-2.5 py-0.5 text-xs font-medium text-purple-700">
      <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{PAYMENT_METHOD_LABELS[method] || method}</span>
    </span>
  );
}

const CLASSIFICATION_STYLES = {
  income: {
    badge: "bg-emerald-50 text-emerald-700",
    text: "text-emerald-700",
    Icon: ArrowDownLeft,
    Arrow: null,
  },
  expense: {
    badge: "bg-red-50 text-red-700",
    text: "text-red-600",
    Icon: ArrowUpRight,
    Arrow: null,
  },
  [ENTRY_KINDS.BANK_WITHDRAWAL]: {
    badge: "bg-sky-50 text-sky-800 border border-sky-200/70",
    text: "text-sky-700",
    Icon: Building2,
    Arrow: ArrowDownLeft,
  },
  [ENTRY_KINDS.OWNER_CONTRIBUTION]: {
    badge: "bg-indigo-50 text-indigo-800 border border-indigo-200/70",
    text: "text-indigo-700",
    Icon: UserPlus,
    Arrow: ArrowDownLeft,
  },
  [ENTRY_KINDS.BANK_DEPOSIT]: {
    badge: "bg-slate-100 text-slate-800 border border-slate-200",
    text: "text-slate-700",
    Icon: Building2,
    Arrow: ArrowUpRight,
  },
  [ENTRY_KINDS.OWNER_WITHDRAWAL]: {
    badge: "bg-amber-50 text-amber-900 border border-amber-200/80",
    text: "text-amber-800",
    Icon: UserMinus,
    Arrow: ArrowUpRight,
  },
  unknown: {
    badge: "bg-slate-100 text-slate-600 border border-slate-200",
    text: "text-slate-600",
    Icon: AlertCircle,
    Arrow: null,
  },
};

export function getClassificationVisual(entryOrType) {
  const cls = resolveTransactionClassification(
    typeof entryOrType === "string" ? { type: entryOrType } : entryOrType
  );
  const styleKey = cls.isUnknown
    ? "unknown"
    : cls.isCashMovement
      ? cls.entryKind
      : cls.type;
  const visual = CLASSIFICATION_STYLES[styleKey] || CLASSIFICATION_STYLES.unknown;
  return { cls, ...visual };
}

export function TypeLabel({ entry, type, asBadge = false }) {
  const { cls, badge, text, Icon, Arrow } = getClassificationVisual(entry || { type });

  if (asBadge) {
    return (
      <span className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-xs font-medium ${badge}`}>
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {Arrow && <Arrow className="h-3 w-3 shrink-0 -ml-0.5" aria-hidden="true" />}
        <span>{cls.shortLabel}</span>
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center gap-1 text-sm font-medium ${text}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {Arrow && <Arrow className="h-3 w-3 shrink-0 -ml-0.5" aria-hidden="true" />}
      <span>{cls.shortLabel}</span>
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
      <Check className="h-3 w-3" aria-hidden="true" />
      <span>Completed</span>
    </span>
  );
}

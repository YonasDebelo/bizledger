import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  Banknote,
  Building2,
  Check,
  Clock,
  CreditCard,
  HandCoins,
  Smartphone,
  UserCheck,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { useI18n } from "../../context/I18nContext";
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
  "Credit repayment": "bg-indigo-50 text-indigo-700",
};

const CATEGORY_KEY_MAP = {
  Sales: "transactions.catSales",
  Supplies: "transactions.catSupplies",
  Expenses: "transactions.catExpenses",
  Utilities: "transactions.catUtilities",
  Transport: "transactions.catTransport",
  Other: "transactions.catOther",
  "Cash movement": "transactions.catCashMovement",
  "Credit repayment": "transactions.catCreditRepayment",
};

export function useTranslatedPaymentLabel() {
  const { t } = useI18n();
  return (method) => {
    if (!method) return t("transactions.payLaterBadge");
    if (method === "cash") return t("dashboard.cashChannel");
    if (method === "card") return t("dashboard.cardChannel");
    if (method === "mobile_money") return t("dashboard.mobileMoneyChannel");
    return method;
  };
}

export function useTranslatedClassificationLabel() {
  const { t } = useI18n();
  return (cls) => {
    if (!cls || cls.isUnknown) return t("transactions.classificationUnknown");
    if (cls.entryKind === ENTRY_KINDS.CREDIT_SALE) return t("transactions.classificationCreditSale");
    if (cls.entryKind === ENTRY_KINDS.CREDIT_REPAYMENT) return t("transactions.classificationCreditRepayment");
    if (cls.entryKind === ENTRY_KINDS.BANK_WITHDRAWAL) return t("transactions.classificationBankWithdrawal");
    if (cls.entryKind === ENTRY_KINDS.OWNER_CONTRIBUTION) return t("transactions.classificationOwnerContribution");
    if (cls.entryKind === ENTRY_KINDS.BANK_DEPOSIT) return t("transactions.classificationBankDeposit");
    if (cls.entryKind === ENTRY_KINDS.OWNER_WITHDRAWAL) return t("transactions.classificationOwnerWithdrawal");
    if (cls.type === "income") return t("transactions.classificationIncome");
    if (cls.type === "expense") return t("transactions.classificationExpense");
    return cls.shortLabel;
  };
}

export function CategoryBadge({ category }) {
  const { t } = useI18n();
  const style = CATEGORY_STYLES[category] || "bg-slate-100 text-slate-700";
  const labelKey = CATEGORY_KEY_MAP[category];
  return (
    <span className={`inline-flex items-center rounded-md px-2.5 py-0.5 text-xs font-medium ${style}`}>
      {labelKey ? t(labelKey) : category}
    </span>
  );
}

export function PaymentMethodBadge({ method }) {
  const { t } = useI18n();
  if (!method) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-50 border border-amber-200/70 px-2.5 py-0.5 text-xs font-medium text-amber-900">
        <HandCoins className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{t("transactions.payLaterBadge")}</span>
      </span>
    );
  }
  if (method === "cash") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
        <Banknote className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{t("dashboard.cashChannel")}</span>
      </span>
    );
  }
  if (method === "card") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
        <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{t("dashboard.cardChannel")}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-purple-50 px-2.5 py-0.5 text-xs font-medium text-purple-700">
      <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{t("dashboard.mobileMoneyChannel")}</span>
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
  [ENTRY_KINDS.CREDIT_SALE]: {
    badge: "bg-amber-50 text-amber-900 border border-amber-200/80",
    text: "text-amber-900",
    Icon: HandCoins,
    Arrow: null,
  },
  [ENTRY_KINDS.CREDIT_REPAYMENT]: {
    badge: "bg-indigo-50 text-indigo-800 border border-indigo-200/70",
    text: "text-indigo-700",
    Icon: UserCheck,
    Arrow: ArrowDownLeft,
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
    : cls.isCashMovement || cls.isCredit
      ? cls.entryKind
      : cls.type;
  const visual = CLASSIFICATION_STYLES[styleKey] || CLASSIFICATION_STYLES.unknown;
  return { cls, ...visual };
}

export function TypeLabel({ entry, type, asBadge = false, compact = false }) {
  const getClassLabel = useTranslatedClassificationLabel();
  const { cls, badge, text, Icon, Arrow } = getClassificationVisual(entry || { type });
  const label = getClassLabel(cls);

  if (asBadge) {
    return (
      <span className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-xs font-medium ${badge}`}>
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {Arrow && <Arrow className="h-3 w-3 shrink-0 -ml-0.5" aria-hidden="true" />}
        <span>{label}</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1 font-medium ${
        compact ? "text-xs" : "text-sm"
      } ${text}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {Arrow && <Arrow className="h-3 w-3 shrink-0 -ml-0.5" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

export function StatusBadge({ status }) {
  const { t } = useI18n();
  if (status === "Voided") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-600">
        <Ban className="h-3 w-3" aria-hidden="true" />
        <span>{t("common.voided")}</span>
      </span>
    );
  }
  if (status === "Pending") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
        <Clock className="h-3 w-3" aria-hidden="true" />
        <span>{t("common.pending")}</span>
      </span>
    );
  }
  if (status === "Failed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700">
        <X className="h-3 w-3" aria-hidden="true" />
        <span>{t("common.failed")}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
      <Check className="h-3 w-3" aria-hidden="true" />
      <span>{t("common.completed")}</span>
    </span>
  );
}

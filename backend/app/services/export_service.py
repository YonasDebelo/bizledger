import csv
from datetime import date
import io
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.credit import CreditRepayment, CreditSale, Customer
from app.models.transaction import EntryKind, EntryScope, PaymentMethod, Transaction, TransactionType
from app.services.credit_service import list_credit_sales, list_customers
from app.services.ledger_service import build_transaction_credit_metadata
from app.services.transaction_service import build_filtered_transactions_query

MAX_EXPORT_ROWS = 10_000
_FORMULA_TRIGGER_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


class ExportLimitExceededError(Exception):
    """Raised when an export matches more than MAX_EXPORT_ROWS records."""

    def __init__(self, count: int, limit: int = MAX_EXPORT_ROWS) -> None:
        super().__init__(
            f"Export matches {count} rows, which exceeds the safe limit of {limit} rows. "
            "Please narrow your date range or filters."
        )
        self.count = count
        self.limit = limit


def sanitize_csv_text(value: str | None) -> str:
    """
    Neutralize spreadsheet formula interpretation (CSV injection) on untrusted text cells
    while keeping legitimate Unicode (English, Amharic, Afaan Oromoo) intact.
    """
    if value is None:
        return ""
    text = str(value)
    if not text:
        return ""
    stripped = text.lstrip(" ")
    if text.startswith(_FORMULA_TRIGGER_PREFIXES) or (
        stripped and stripped.startswith(_FORMULA_TRIGGER_PREFIXES)
    ):
        return f"'{text}"
    return text


def _encode_csv_rows(headers: list[str], rows: list[list[str]]) -> bytes:
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL)
    writer.writerow(headers)
    writer.writerows(rows)
    # UTF-8 with BOM ensures Excel and LibreOffice open Ethiopic/Oromoo characters reliably.
    return buf.getvalue().encode("utf-8-sig")


def export_transactions_csv(
    db: Session,
    *,
    user_id: int,
    business_date: date | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    search: str | None = None,
    entry_scope: EntryScope = EntryScope.ALL,
    entry_kind: EntryKind | None = None,
    tx_type: TransactionType | None = None,
    payment_method: PaymentMethod | None = None,
    digital_only: bool = False,
    include_voided: bool = True,
) -> bytes:
    """Export all matching owner-scoped transactions across pagination boundaries."""
    stmt = build_filtered_transactions_query(
        user_id=user_id,
        business_date=business_date,
        start_date=start_date,
        end_date=end_date,
        search=search,
        entry_scope=entry_scope,
        entry_kind=entry_kind,
        tx_type=tx_type,
        payment_method=payment_method,
        digital_only=digital_only,
        include_voided=include_voided,
    )
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    if total > MAX_EXPORT_ROWS:
        raise ExportLimitExceededError(total, MAX_EXPORT_ROWS)

    items = list(
        db.scalars(
            stmt.order_by(
                Transaction.business_date.desc(),
                Transaction.transaction_time.desc(),
                Transaction.id.desc(),
            ).limit(MAX_EXPORT_ROWS)
        ).all()
    )
    meta_map = build_transaction_credit_metadata(db, user_id=user_id, transactions=items)

    headers = [
        "Transaction ID",
        "Business Date",
        "Time",
        "Entry Kind",
        "Type",
        "Category",
        "Description",
        "Payment Method",
        "Amount (ETB)",
        "Status",
        "Customer Name",
        "Credit Sale ID",
    ]
    rows: list[list[str]] = []
    for tx in items:
        meta = meta_map.get(tx.id, {})
        rows.append(
            [
                str(tx.id),
                tx.business_date.isoformat(),
                tx.transaction_time.strftime("%H:%M:%S"),
                sanitize_csv_text(tx.entry_kind),
                sanitize_csv_text(tx.type),
                sanitize_csv_text(tx.category),
                sanitize_csv_text(tx.description),
                sanitize_csv_text(tx.payment_method or "credit_pay_later"),
                f"{tx.amount:.2f}",
                sanitize_csv_text(tx.status),
                sanitize_csv_text(str(meta.get("customer_name") or "")),
                str(meta.get("credit_sale_id") or ""),
            ]
        )
    return _encode_csv_rows(headers, rows)


def export_credit_csv(
    db: Session,
    *,
    user_id: int,
    view: Literal["balances", "sales", "repayments"] = "balances",
    customer_id: int | None = None,
    as_of_date: date | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    status_filter: str = "all",
    search: str | None = None,
) -> bytes:
    """
    Export owner-scoped customer credit balances, sales, or repayments as safe UTF-8 CSV.

    Intentionally excludes customer phone numbers and private free-form notes to minimize
    personal data exposure in exported spreadsheets.
    """
    effective_as_of = as_of_date or date.today()

    if view == "balances":
        cust_status = (
            status_filter if status_filter in ("all", "owing", "overdue", "settled") else "all"
        )
        items, total = list_customers(
            db,
            user_id=user_id,
            search=search,
            status_filter=cust_status,  # type: ignore[arg-type]
            as_of_date=effective_as_of,
            customer_id_filter=customer_id,
            page=1,
            page_size=MAX_EXPORT_ROWS + 1,
        )
        if total > MAX_EXPORT_ROWS:
            raise ExportLimitExceededError(total, MAX_EXPORT_ROWS)
        headers = [
            "Customer ID",
            "Customer Name",
            "As Of Date",
            "Total Credit Sales (ETB)",
            "Total Repaid (ETB)",
            "Outstanding As Of Date (ETB)",
            "Current Outstanding (ETB)",
            "Overdue Amount (ETB)",
            "Status",
            "Last Activity Date",
        ]
        rows = [
            [
                str(c.id),
                sanitize_csv_text(c.name),
                effective_as_of.isoformat(),
                f"{c.total_credit_sales:.2f}",
                f"{c.total_repaid:.2f}",
                f"{c.as_of_outstanding:.2f}",
                f"{c.outstanding_balance:.2f}",
                f"{c.overdue_amount:.2f}",
                sanitize_csv_text(c.status),
                c.last_activity_date.isoformat() if c.last_activity_date else "",
            ]
            for c in items[:MAX_EXPORT_ROWS]
        ]
        return _encode_csv_rows(headers, rows)

    if view == "sales":
        sale_status = (
            status_filter
            if status_filter in ("all", "active", "settled", "overdue", "voided")
            else "all"
        )
        items, total = list_credit_sales(
            db,
            user_id=user_id,
            customer_id=customer_id,
            status_filter=sale_status,  # type: ignore[arg-type]
            start_date=start_date,
            end_date=end_date,
            as_of_date=effective_as_of,
            search=search,
            page=1,
            page_size=MAX_EXPORT_ROWS + 1,
        )
        if total > MAX_EXPORT_ROWS:
            raise ExportLimitExceededError(total, MAX_EXPORT_ROWS)
        headers = [
            "Credit Sale ID",
            "Transaction ID",
            "Customer Name",
            "Business Date",
            "Due Date",
            "Description",
            "Original Sale Amount (ETB)",
            "Initial Payment (ETB)",
            "Paid As Of Date (ETB)",
            "Outstanding As Of Date (ETB)",
            "Current Outstanding (ETB)",
            "Record Status",
            "Payment Status",
        ]
        rows = [
            [
                str(s.id),
                str(s.transaction_id),
                sanitize_csv_text(s.customer_name),
                s.business_date.isoformat(),
                s.due_date.isoformat() if s.due_date else "",
                sanitize_csv_text(s.description),
                f"{s.original_amount:.2f}",
                f"{s.initial_payment_amount:.2f}",
                f"{s.as_of_paid_amount:.2f}",
                f"{s.as_of_outstanding_amount:.2f}",
                f"{s.outstanding_amount:.2f}",
                sanitize_csv_text(s.status.value),
                sanitize_csv_text(s.payment_status),
            ]
            for s in items[:MAX_EXPORT_ROWS]
        ]
        return _encode_csv_rows(headers, rows)

    # repayments view
    stmt = (
        select(CreditRepayment, Transaction, Customer.name, CreditSale.id)
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .join(
            CreditSale,
            (CreditSale.id == CreditRepayment.credit_sale_id)
            & (CreditSale.user_id == CreditRepayment.user_id),
        )
        .join(
            Customer,
            (Customer.id == CreditSale.customer_id) & (Customer.user_id == CreditSale.user_id),
        )
        .where(CreditRepayment.user_id == user_id)
    )
    if customer_id is not None:
        stmt = stmt.where(CreditSale.customer_id == customer_id)
    if start_date is not None:
        stmt = stmt.where(Transaction.business_date >= start_date)
    if end_date is not None:
        stmt = stmt.where(Transaction.business_date <= end_date)
    if status_filter in ("active", "voided"):
        stmt = stmt.where(CreditRepayment.status == status_filter)
    if search and search.strip():
        escaped = search.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        stmt = stmt.where(Customer.name.ilike(pattern, escape="\\") | Transaction.description.ilike(pattern, escape="\\"))

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    if total > MAX_EXPORT_ROWS:
        raise ExportLimitExceededError(total, MAX_EXPORT_ROWS)

    rows_raw = db.execute(
        stmt.order_by(
            Transaction.business_date.desc(),
            Transaction.transaction_time.desc(),
            CreditRepayment.id.desc(),
        ).limit(MAX_EXPORT_ROWS)
    ).all()
    headers = [
        "Repayment ID",
        "Credit Sale ID",
        "Transaction ID",
        "Customer Name",
        "Business Date",
        "Time",
        "Payment Type",
        "Payment Method",
        "Amount (ETB)",
        "Description",
        "Status",
    ]
    rows = [
        [
            str(rep.id),
            str(sale_id),
            str(rep.transaction_id),
            sanitize_csv_text(cust_name),
            tx.business_date.isoformat(),
            tx.transaction_time.strftime("%H:%M:%S"),
            "initial_payment" if rep.is_initial_payment else "repayment",
            sanitize_csv_text(tx.payment_method or ""),
            f"{tx.amount:.2f}",
            sanitize_csv_text(tx.description),
            sanitize_csv_text(rep.status),
        ]
        for rep, tx, cust_name, sale_id in rows_raw
    ]
    return _encode_csv_rows(headers, rows)

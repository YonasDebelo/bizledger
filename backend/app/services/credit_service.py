from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
import hashlib
import json
from typing import Literal
import uuid

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.credit import (
    CreditIdempotencyKey,
    CreditIdempotencyOperation,
    CreditRecordStatus,
    CreditRepayment,
    CreditSale,
    Customer,
)
from app.models.transaction import (
    EntryKind,
    PaymentMethod,
    Transaction,
    TransactionStatus,
    TransactionType,
)
from app.schemas.credit import (
    CreditRepaymentCreate,
    CreditRepaymentResponse,
    CreditSaleCreate,
    CreditSaleResponse,
    CreditSaleUpdate,
    CreditSummaryResponse,
    CustomerCreate,
    CustomerDetailResponse,
    CustomerSummaryResponse,
    CustomerUpdate,
)
from app.services.closing_service import acquire_user_day_lock, ensure_days_open
from app.services.ledger_service import ZERO, calculate_outstanding_credit, quantize_money


class CustomerNotFoundError(Exception):
    """Raised when a customer does not exist or is not owned by the current user."""


class CreditSaleNotFoundError(Exception):
    """Raised when a credit sale does not exist or is not owned by the current user."""


class CreditRepaymentNotFoundError(Exception):
    """Raised when a repayment does not exist or is not owned by the current user."""


class CreditConflictError(Exception):
    """Base error for credit financial state conflicts (mapped to HTTP 409)."""

    def __init__(self, message: str, code: str = "CREDIT_CONFLICT") -> None:
        super().__init__(message)
        self.code = code


class CreditValidationError(Exception):
    """Domain validation error for credit operations (mapped to HTTP 422)."""

    def __init__(self, message: str, code: str = "CREDIT_VALIDATION_ERROR") -> None:
        super().__init__(message)
        self.code = code


class CreditIdempotencyConflictError(CreditConflictError):
    """Raised when a credit Idempotency-Key conflicts with prior state."""


@dataclass(frozen=True)
class CreditSaleCreateResult:
    sale: CreditSaleResponse
    replayed: bool = False


@dataclass(frozen=True)
class CreditRepaymentCreateResult:
    repayment: CreditRepaymentResponse
    replayed: bool = False


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _hash_canonical(canonical: dict) -> str:
    encoded = json.dumps(
        canonical,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def compute_credit_sale_request_hash(payload: CreditSaleCreate) -> str:
    return _hash_canonical(
        {
            "amount": f"{payload.amount:.2f}",
            "business_date": payload.business_date.isoformat(),
            "category": payload.category or "Sales",
            "customer_id": payload.customer_id,
            "description": payload.description,
            "due_date": payload.due_date.isoformat() if payload.due_date else None,
            "initial_payment_amount": f"{payload.initial_payment_amount:.2f}",
            "initial_payment_method": (
                payload.initial_payment_method.value if payload.initial_payment_method else None
            ),
            "transaction_time": payload.transaction_time.isoformat(timespec="microseconds"),
        }
    )


def compute_repayment_request_hash(sale_id: int, payload: CreditRepaymentCreate) -> str:
    return _hash_canonical(
        {
            "amount": f"{payload.amount:.2f}",
            "business_date": payload.business_date.isoformat(),
            "credit_sale_id": sale_id,
            "description": payload.description,
            "payment_method": payload.payment_method.value,
            "transaction_time": payload.transaction_time.isoformat(timespec="microseconds"),
        }
    )


def _is_credit_idempotency_unique_violation(exc: IntegrityError) -> bool:
    orig = getattr(exc, "orig", None)
    sqlstate = getattr(orig, "sqlstate", None)
    diag = getattr(orig, "diag", None)
    constraint_name = getattr(diag, "constraint_name", None)
    return sqlstate == "23505" and constraint_name == "uq_credit_idempotency_keys_user_op_key"


def _compute_sale_payment_status(
    *,
    status: str,
    outstanding: Decimal,
    paid: Decimal,
    due_date: date | None,
    as_of_date: date,
) -> tuple[Literal["voided", "settled", "overdue", "partial", "unpaid"], bool]:
    if status == CreditRecordStatus.VOIDED.value:
        return "voided", False
    if outstanding <= ZERO:
        return "settled", False
    is_overdue = due_date is not None and due_date < as_of_date
    if is_overdue:
        return "overdue", True
    if paid > ZERO:
        return "partial", False
    return "unpaid", False


def _serialize_repayment(
    repayment: CreditRepayment,
    tx: Transaction,
    customer_id: int,
    customer_name: str,
) -> CreditRepaymentResponse:
    return CreditRepaymentResponse(
        id=repayment.id,
        credit_sale_id=repayment.credit_sale_id,
        transaction_id=repayment.transaction_id,
        customer_id=customer_id,
        customer_name=customer_name,
        amount=quantize_money(tx.amount),
        payment_method=PaymentMethod(tx.payment_method),
        business_date=tx.business_date,
        transaction_time=tx.transaction_time,
        description=tx.description,
        is_initial_payment=bool(repayment.is_initial_payment),
        status=CreditRecordStatus(repayment.status),
        voided_at=repayment.voided_at,
        void_reason=repayment.void_reason,
        created_at=repayment.created_at,
        updated_at=repayment.updated_at,
    )


def _fetch_repayments_by_sale_ids(
    db: Session,
    *,
    user_id: int,
    sale_ids: list[int],
) -> dict[int, list[CreditRepaymentResponse]]:
    if not sale_ids:
        return {}
    rows = db.execute(
        select(CreditRepayment, Transaction, Customer.id, Customer.name)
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
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.credit_sale_id.in_(sale_ids),
        )
        .order_by(
            Transaction.business_date.desc(),
            Transaction.transaction_time.desc(),
            CreditRepayment.id.desc(),
        )
    ).all()
    grouped: dict[int, list[CreditRepaymentResponse]] = {}
    for rep, tx, cust_id, cust_name in rows:
        grouped.setdefault(rep.credit_sale_id, []).append(
            _serialize_repayment(rep, tx, cust_id, cust_name)
        )
    return grouped


def _build_sale_response(
    *,
    sale: CreditSale,
    tx: Transaction,
    customer_name: str,
    repayments: list[CreditRepaymentResponse],
    as_of_date: date,
    include_repayments: bool = True,
) -> CreditSaleResponse:
    original_amount = quantize_money(tx.amount)
    active_repayments = [r for r in repayments if r.status == CreditRecordStatus.ACTIVE]
    initial_amount = quantize_money(
        sum((r.amount for r in active_repayments if r.is_initial_payment), ZERO)
    )
    if sale.status == CreditRecordStatus.VOIDED.value:
        paid_amount = ZERO
        as_of_paid = ZERO
        outstanding = ZERO
        as_of_outstanding = ZERO
    else:
        paid_amount = quantize_money(sum((r.amount for r in active_repayments), ZERO))
        as_of_paid = quantize_money(
            sum(
                (r.amount for r in active_repayments if r.business_date <= as_of_date),
                ZERO,
            )
        )
        outstanding = quantize_money(max(ZERO, original_amount - paid_amount))
        as_of_outstanding = (
            quantize_money(max(ZERO, original_amount - as_of_paid))
            if tx.business_date <= as_of_date
            else ZERO
        )

    effective_due_outstanding = as_of_outstanding if tx.business_date <= as_of_date else ZERO
    payment_status, is_overdue = _compute_sale_payment_status(
        status=sale.status,
        outstanding=outstanding,
        paid=paid_amount,
        due_date=sale.due_date,
        as_of_date=as_of_date,
    )
    if sale.status == CreditRecordStatus.ACTIVE.value and effective_due_outstanding <= ZERO:
        is_overdue = False

    return CreditSaleResponse(
        id=sale.id,
        customer_id=sale.customer_id,
        customer_name=customer_name,
        transaction_id=sale.transaction_id,
        description=tx.description,
        category=tx.category,
        original_amount=original_amount,
        initial_payment_amount=initial_amount,
        paid_amount=paid_amount,
        as_of_paid_amount=as_of_paid,
        outstanding_amount=outstanding,
        as_of_outstanding_amount=as_of_outstanding,
        business_date=tx.business_date,
        transaction_time=tx.transaction_time,
        due_date=sale.due_date,
        status=CreditRecordStatus(sale.status),
        payment_status=payment_status,
        is_overdue=is_overdue,
        voided_at=sale.voided_at,
        void_reason=sale.void_reason,
        created_at=sale.created_at,
        updated_at=sale.updated_at,
        repayments=repayments if include_repayments else [],
    )


def _load_single_customer_summary(
    db: Session,
    *,
    user_id: int,
    customer_id: int,
    as_of_date: date,
) -> CustomerSummaryResponse:
    items, _total = list_customers(
        db,
        user_id=user_id,
        customer_id_filter=customer_id,
        as_of_date=as_of_date,
        page=1,
        page_size=1,
    )
    if not items:
        raise CustomerNotFoundError("Customer not found.")
    return items[0]


def list_customers(
    db: Session,
    *,
    user_id: int,
    search: str | None = None,
    status_filter: Literal["all", "owing", "overdue", "settled"] = "all",
    as_of_date: date | None = None,
    customer_id_filter: int | None = None,
    page: int = 1,
    page_size: int = 20,
) -> tuple[list[CustomerSummaryResponse], int]:
    """Single-query aggregated customer listing with exact computed balances (zero N+1)."""
    effective_as_of = as_of_date or date.today()

    paid_all_subq = (
        select(
            CreditRepayment.credit_sale_id.label("sale_id"),
            func.coalesce(func.sum(Transaction.amount), ZERO).label("paid_all"),
            func.max(Transaction.business_date).label("last_repay_date"),
        )
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
        .group_by(CreditRepayment.credit_sale_id)
        .subquery()
    )

    paid_as_of_subq = (
        select(
            CreditRepayment.credit_sale_id.label("sale_id"),
            func.coalesce(func.sum(Transaction.amount), ZERO).label("paid_as_of"),
        )
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
            Transaction.business_date <= effective_as_of,
        )
        .group_by(CreditRepayment.credit_sale_id)
        .subquery()
    )

    sale_paid_all = func.coalesce(paid_all_subq.c.paid_all, ZERO)
    sale_paid_as_of = func.coalesce(paid_as_of_subq.c.paid_as_of, ZERO)
    sale_outstanding_all = func.greatest(Transaction.amount - sale_paid_all, ZERO)
    sale_outstanding_as_of = func.greatest(Transaction.amount - sale_paid_as_of, ZERO)

    is_as_of_sale = Transaction.business_date <= effective_as_of
    is_overdue_sale = (
        is_as_of_sale
        & CreditSale.due_date.is_not(None)
        & (CreditSale.due_date < effective_as_of)
        & (sale_outstanding_as_of > ZERO)
    )

    sale_agg_subq = (
        select(
            CreditSale.customer_id.label("customer_id"),
            func.coalesce(func.sum(Transaction.amount), ZERO).label("total_sales"),
            func.coalesce(func.sum(sale_paid_all), ZERO).label("total_repaid"),
            func.coalesce(func.sum(sale_outstanding_all), ZERO).label("outstanding_balance"),
            func.max(
                func.greatest(
                    Transaction.business_date,
                    func.coalesce(paid_all_subq.c.last_repay_date, Transaction.business_date),
                )
            ).label("last_activity_date"),
            func.count(CreditSale.id).label("active_sale_count"),
        )
        .select_from(CreditSale)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .outerjoin(paid_all_subq, paid_all_subq.c.sale_id == CreditSale.id)
        .where(
            CreditSale.user_id == user_id,
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
        .group_by(CreditSale.customer_id)
        .subquery()
    )

    from sqlalchemy import case

    sale_as_of_subq = (
        select(
            CreditSale.customer_id.label("customer_id"),
            func.coalesce(
                func.sum(case((is_as_of_sale, sale_outstanding_as_of), else_=ZERO)),
                ZERO,
            ).label("as_of_outstanding"),
            func.coalesce(
                func.sum(case((is_overdue_sale, sale_outstanding_as_of), else_=ZERO)),
                ZERO,
            ).label("overdue_amount"),
            func.count(case((is_overdue_sale, CreditSale.id), else_=None)).label("overdue_count"),
        )
        .select_from(CreditSale)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .outerjoin(paid_as_of_subq, paid_as_of_subq.c.sale_id == CreditSale.id)
        .where(
            CreditSale.user_id == user_id,
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
        .group_by(CreditSale.customer_id)
        .subquery()
    )

    outstanding_expr = func.coalesce(sale_agg_subq.c.outstanding_balance, ZERO)
    as_of_outstanding_expr = func.coalesce(sale_as_of_subq.c.as_of_outstanding, ZERO)
    overdue_amount_expr = func.coalesce(sale_as_of_subq.c.overdue_amount, ZERO)
    overdue_count_expr = func.coalesce(sale_as_of_subq.c.overdue_count, 0)

    base_stmt = (
        select(
            Customer,
            func.coalesce(sale_agg_subq.c.total_sales, ZERO).label("total_credit_sales"),
            func.coalesce(sale_agg_subq.c.total_repaid, ZERO).label("total_repaid"),
            outstanding_expr.label("outstanding_balance"),
            as_of_outstanding_expr.label("as_of_outstanding"),
            overdue_amount_expr.label("overdue_amount"),
            overdue_count_expr.label("overdue_count"),
            func.coalesce(sale_agg_subq.c.active_sale_count, 0).label("active_sale_count"),
            sale_agg_subq.c.last_activity_date.label("last_activity_date"),
        )
        .outerjoin(sale_agg_subq, sale_agg_subq.c.customer_id == Customer.id)
        .outerjoin(sale_as_of_subq, sale_as_of_subq.c.customer_id == Customer.id)
        .where(Customer.user_id == user_id)
    )

    if customer_id_filter is not None:
        base_stmt = base_stmt.where(Customer.id == customer_id_filter)

    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        base_stmt = base_stmt.where(
            or_(
                Customer.name.ilike(pattern, escape="\\"),
                Customer.phone.ilike(pattern, escape="\\"),
            )
        )

    if status_filter == "owing":
        base_stmt = base_stmt.where(outstanding_expr > ZERO)
    elif status_filter == "overdue":
        base_stmt = base_stmt.where(overdue_amount_expr > ZERO)
    elif status_filter == "settled":
        base_stmt = base_stmt.where(outstanding_expr <= ZERO)

    total = db.scalar(select(func.count()).select_from(base_stmt.subquery())) or 0

    rows = db.execute(
        base_stmt.order_by(
            overdue_amount_expr.desc(),
            outstanding_expr.desc(),
            Customer.name.asc(),
            Customer.id.asc(),
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    items: list[CustomerSummaryResponse] = []
    for row in rows:
        customer: Customer = row[0]
        outstanding_val = quantize_money(row.outstanding_balance)
        as_of_val = quantize_money(row.as_of_outstanding)
        overdue_val = quantize_money(row.overdue_amount)
        overdue_cnt = int(row.overdue_count or 0)
        if overdue_val > ZERO:
            cust_status: Literal["overdue", "owing", "settled"] = "overdue"
        elif outstanding_val > ZERO:
            cust_status = "owing"
        else:
            cust_status = "settled"

        items.append(
            CustomerSummaryResponse(
                id=customer.id,
                name=customer.name,
                phone=customer.phone,
                notes=customer.notes,
                outstanding_balance=outstanding_val,
                as_of_outstanding=as_of_val,
                total_credit_sales=quantize_money(row.total_credit_sales),
                total_repaid=quantize_money(row.total_repaid),
                overdue_amount=overdue_val,
                overdue_count=overdue_cnt,
                active_sale_count=int(row.active_sale_count or 0),
                last_activity_date=row.last_activity_date,
                status=cust_status,
                created_at=customer.created_at,
                updated_at=customer.updated_at,
            )
        )
    return items, total


def create_customer(
    db: Session,
    *,
    user_id: int,
    payload: CustomerCreate,
) -> CustomerSummaryResponse:
    customer = Customer(
        user_id=user_id,
        name=payload.name,
        phone=payload.phone,
        notes=payload.notes,
    )
    db.add(customer)
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    db.refresh(customer)
    return CustomerSummaryResponse(
        id=customer.id,
        name=customer.name,
        phone=customer.phone,
        notes=customer.notes,
        outstanding_balance=ZERO,
        as_of_outstanding=ZERO,
        total_credit_sales=ZERO,
        total_repaid=ZERO,
        overdue_amount=ZERO,
        overdue_count=0,
        active_sale_count=0,
        last_activity_date=None,
        status="settled",
        created_at=customer.created_at,
        updated_at=customer.updated_at,
    )


def update_customer(
    db: Session,
    *,
    user_id: int,
    customer_id: int,
    payload: CustomerUpdate,
    as_of_date: date | None = None,
) -> CustomerSummaryResponse:
    customer = db.scalar(
        select(Customer)
        .where(Customer.id == customer_id, Customer.user_id == user_id)
        .with_for_update()
    )
    if customer is None:
        raise CustomerNotFoundError("Customer not found.")

    customer.name = payload.name
    customer.phone = payload.phone
    customer.notes = payload.notes
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise
    return _load_single_customer_summary(
        db,
        user_id=user_id,
        customer_id=customer_id,
        as_of_date=as_of_date or date.today(),
    )


def get_customer_detail(
    db: Session,
    *,
    user_id: int,
    customer_id: int,
    as_of_date: date | None = None,
) -> CustomerDetailResponse:
    effective_as_of = as_of_date or date.today()
    summary = _load_single_customer_summary(
        db,
        user_id=user_id,
        customer_id=customer_id,
        as_of_date=effective_as_of,
    )
    sales_rows = db.execute(
        select(CreditSale, Transaction)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .where(CreditSale.user_id == user_id, CreditSale.customer_id == customer_id)
        .order_by(
            Transaction.business_date.desc(),
            Transaction.transaction_time.desc(),
            CreditSale.id.desc(),
        )
    ).all()
    sale_ids = [sale.id for sale, _tx in sales_rows]
    repayments_map = _fetch_repayments_by_sale_ids(db, user_id=user_id, sale_ids=sale_ids)

    credit_sales = [
        _build_sale_response(
            sale=sale,
            tx=tx,
            customer_name=summary.name,
            repayments=repayments_map.get(sale.id, []),
            as_of_date=effective_as_of,
            include_repayments=True,
        )
        for sale, tx in sales_rows
    ]
    all_repayments = sorted(
        [rep for reps in repayments_map.values() for rep in reps],
        key=lambda r: (r.business_date, r.transaction_time, r.id),
        reverse=True,
    )
    return CustomerDetailResponse(
        customer=summary,
        credit_sales=credit_sales,
        repayments=all_repayments,
    )


def list_credit_sales(
    db: Session,
    *,
    user_id: int,
    customer_id: int | None = None,
    status_filter: Literal["all", "active", "settled", "overdue", "voided"] = "all",
    business_date: date | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    as_of_date: date | None = None,
    search: str | None = None,
    page: int = 1,
    page_size: int = 20,
) -> tuple[list[CreditSaleResponse], int]:
    effective_as_of = as_of_date or date.today()

    paid_subq = (
        select(
            CreditRepayment.credit_sale_id.label("sale_id"),
            func.coalesce(func.sum(Transaction.amount), ZERO).label("paid_amount"),
        )
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
        )
        .group_by(CreditRepayment.credit_sale_id)
        .subquery()
    )
    outstanding_expr = func.greatest(Transaction.amount - func.coalesce(paid_subq.c.paid_amount, ZERO), ZERO)

    stmt = (
        select(CreditSale, Transaction, Customer.name)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .join(
            Customer,
            (Customer.id == CreditSale.customer_id) & (Customer.user_id == CreditSale.user_id),
        )
        .outerjoin(paid_subq, paid_subq.c.sale_id == CreditSale.id)
        .where(CreditSale.user_id == user_id)
    )

    if customer_id is not None:
        stmt = stmt.where(CreditSale.customer_id == customer_id)
    if business_date is not None:
        stmt = stmt.where(Transaction.business_date == business_date)
    else:
        if start_date is not None:
            stmt = stmt.where(Transaction.business_date >= start_date)
        if end_date is not None:
            stmt = stmt.where(Transaction.business_date <= end_date)
    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        stmt = stmt.where(
            or_(
                Customer.name.ilike(pattern, escape="\\"),
                Transaction.description.ilike(pattern, escape="\\"),
                Transaction.category.ilike(pattern, escape="\\"),
            )
        )

    if status_filter == "active":
        stmt = stmt.where(
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            outstanding_expr > ZERO,
        )
    elif status_filter == "settled":
        stmt = stmt.where(
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            outstanding_expr <= ZERO,
        )
    elif status_filter == "overdue":
        stmt = stmt.where(
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            CreditSale.due_date.is_not(None),
            CreditSale.due_date < effective_as_of,
            outstanding_expr > ZERO,
        )
    elif status_filter == "voided":
        stmt = stmt.where(CreditSale.status == CreditRecordStatus.VOIDED.value)

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.execute(
        stmt.order_by(
            Transaction.business_date.desc(),
            Transaction.transaction_time.desc(),
            CreditSale.id.desc(),
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    sale_ids = [sale.id for sale, _tx, _name in rows]
    repayments_map = _fetch_repayments_by_sale_ids(db, user_id=user_id, sale_ids=sale_ids)

    items = [
        _build_sale_response(
            sale=sale,
            tx=tx,
            customer_name=cust_name,
            repayments=repayments_map.get(sale.id, []),
            as_of_date=effective_as_of,
            include_repayments=True,
        )
        for sale, tx, cust_name in rows
    ]
    return items, total


def get_credit_sale(
    db: Session,
    *,
    user_id: int,
    sale_id: int,
    as_of_date: date | None = None,
) -> CreditSaleResponse:
    effective_as_of = as_of_date or date.today()
    row = db.execute(
        select(CreditSale, Transaction, Customer.name)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .join(
            Customer,
            (Customer.id == CreditSale.customer_id) & (Customer.user_id == CreditSale.user_id),
        )
        .where(CreditSale.user_id == user_id, CreditSale.id == sale_id)
    ).one_or_none()
    if row is None:
        raise CreditSaleNotFoundError("Credit sale not found.")
    sale, tx, cust_name = row
    repayments_map = _fetch_repayments_by_sale_ids(db, user_id=user_id, sale_ids=[sale.id])
    return _build_sale_response(
        sale=sale,
        tx=tx,
        customer_name=cust_name,
        repayments=repayments_map.get(sale.id, []),
        as_of_date=effective_as_of,
        include_repayments=True,
    )


def create_credit_sale(
    db: Session,
    *,
    user_id: int,
    payload: CreditSaleCreate,
    idempotency_key: uuid.UUID | None = None,
    as_of_date: date | None = None,
) -> CreditSaleCreateResult:
    """
    Atomically create a commercial credit sale (Dubé) and optional immediate partial payment.

    The authoritative sale amount lives on Transaction (entry_kind='credit_sale', type='income',
    payment_method=NULL). Any immediate payment is stored consistently as a linked
    CreditRepayment (is_initial_payment=True) with Transaction (entry_kind='credit_repayment',
    type='collection', payment_method=initial_payment_method).
    """
    effective_as_of = as_of_date or payload.business_date
    request_hash = compute_credit_sale_request_hash(payload) if idempotency_key else None

    def _execute() -> CreditSaleCreateResult:
        acquire_user_day_lock(db, user_id=user_id, business_dates=[])
        if idempotency_key is not None:
            existing_key = db.scalar(
                select(CreditIdempotencyKey).where(
                    CreditIdempotencyKey.user_id == user_id,
                    CreditIdempotencyKey.operation
                    == CreditIdempotencyOperation.CREDIT_SALE_CREATE.value,
                    CreditIdempotencyKey.idempotency_key == idempotency_key,
                )
            )
            if existing_key is not None:
                if existing_key.request_hash != request_hash:
                    db.rollback()
                    raise CreditIdempotencyConflictError(
                        "Idempotency-Key has already been used with a different credit sale payload.",
                        code="IDEMPOTENCY_PAYLOAD_MISMATCH",
                    )
                if existing_key.credit_sale_id is None:
                    db.rollback()
                    raise CreditIdempotencyConflictError(
                        "The credit sale created with this Idempotency-Key is no longer available.",
                        code="IDEMPOTENCY_TRANSACTION_DELETED",
                    )
                sale_resp = get_credit_sale(
                    db,
                    user_id=user_id,
                    sale_id=existing_key.credit_sale_id,
                    as_of_date=effective_as_of,
                )
                db.rollback()
                return CreditSaleCreateResult(sale=sale_resp, replayed=True)

        ensure_days_open(db, user_id=user_id, business_dates=[payload.business_date])

        customer = db.scalar(
            select(Customer)
            .where(Customer.id == payload.customer_id, Customer.user_id == user_id)
            .with_for_update()
        )
        if customer is None:
            db.rollback()
            raise CustomerNotFoundError("Customer not found.")

        sale_tx = Transaction(
            user_id=user_id,
            business_date=payload.business_date,
            transaction_time=payload.transaction_time,
            entry_kind=EntryKind.CREDIT_SALE.value,
            type=TransactionType.INCOME.value,
            amount=payload.amount,
            description=payload.description,
            category=payload.category or "Sales",
            payment_method=None,
            status=TransactionStatus.COMPLETED.value,
        )
        db.add(sale_tx)
        db.flush()

        credit_sale = CreditSale(
            user_id=user_id,
            customer_id=customer.id,
            transaction_id=sale_tx.id,
            due_date=payload.due_date,
            status=CreditRecordStatus.ACTIVE.value,
        )
        db.add(credit_sale)
        db.flush()

        if payload.initial_payment_amount > ZERO and payload.initial_payment_method is not None:
            init_desc = f"Initial payment — {payload.description}"[:255]
            init_tx = Transaction(
                user_id=user_id,
                business_date=payload.business_date,
                transaction_time=payload.transaction_time,
                entry_kind=EntryKind.CREDIT_REPAYMENT.value,
                type=TransactionType.COLLECTION.value,
                amount=payload.initial_payment_amount,
                description=init_desc,
                category="Credit repayment",
                payment_method=payload.initial_payment_method.value,
                status=TransactionStatus.COMPLETED.value,
            )
            db.add(init_tx)
            db.flush()

            init_repayment = CreditRepayment(
                user_id=user_id,
                credit_sale_id=credit_sale.id,
                transaction_id=init_tx.id,
                is_initial_payment=True,
                status=CreditRecordStatus.ACTIVE.value,
            )
            db.add(init_repayment)

        if idempotency_key is not None and request_hash is not None:
            db.add(
                CreditIdempotencyKey(
                    user_id=user_id,
                    operation=CreditIdempotencyOperation.CREDIT_SALE_CREATE.value,
                    idempotency_key=idempotency_key,
                    request_hash=request_hash,
                    credit_sale_id=credit_sale.id,
                    credit_repayment_id=None,
                )
            )

        db.commit()
        sale_resp = get_credit_sale(
            db,
            user_id=user_id,
            sale_id=credit_sale.id,
            as_of_date=effective_as_of,
        )
        return CreditSaleCreateResult(sale=sale_resp, replayed=False)

    try:
        return _execute()
    except IntegrityError as exc:
        db.rollback()
        if idempotency_key is not None and _is_credit_idempotency_unique_violation(exc):
            return _execute()
        raise
    except BaseException:
        db.rollback()
        raise


def update_credit_sale(
    db: Session,
    *,
    user_id: int,
    sale_id: int,
    payload: CreditSaleUpdate,
    as_of_date: date | None = None,
) -> CreditSaleResponse:
    """Safely correct description, category, due_date, or amount (never below active repaid total)."""
    effective_as_of = as_of_date or date.today()
    acquire_user_day_lock(db, user_id=user_id, business_dates=[])

    sale = db.scalar(
        select(CreditSale)
        .where(CreditSale.id == sale_id, CreditSale.user_id == user_id)
        .with_for_update()
    )
    if sale is None:
        raise CreditSaleNotFoundError("Credit sale not found.")
    if sale.status == CreditRecordStatus.VOIDED.value:
        raise CreditConflictError("Voided credit sales cannot be edited.", code="CREDIT_SALE_VOIDED")

    tx = db.scalar(
        select(Transaction)
        .where(Transaction.id == sale.transaction_id, Transaction.user_id == user_id)
        .with_for_update()
    )
    if tx is None:
        raise CreditSaleNotFoundError("Linked credit sale transaction not found.")

    ensure_days_open(db, user_id=user_id, business_dates=[tx.business_date])

    if payload.clear_due_date:
        sale.due_date = None
    elif payload.due_date is not None:
        if payload.due_date < tx.business_date:
            raise CreditValidationError(
                "Due date cannot be earlier than the sale business date.",
                code="INVALID_DUE_DATE",
            )
        sale.due_date = payload.due_date

    if payload.description is not None:
        tx.description = payload.description
    if payload.category is not None:
        tx.category = payload.category

    if payload.amount is not None:
        active_paid = quantize_money(
            db.scalar(
                select(func.coalesce(func.sum(Transaction.amount), ZERO))
                .select_from(CreditRepayment)
                .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
                .where(
                    CreditRepayment.user_id == user_id,
                    CreditRepayment.credit_sale_id == sale.id,
                    CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
                    Transaction.status == TransactionStatus.COMPLETED.value,
                )
            )
        )
        if payload.amount < active_paid:
            raise CreditConflictError(
                f"Sale amount cannot be reduced below already recorded repayments ({active_paid:.2f}).",
                code="AMOUNT_BELOW_REPAYMENTS",
            )
        tx.amount = payload.amount

    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise

    return get_credit_sale(db, user_id=user_id, sale_id=sale.id, as_of_date=effective_as_of)


def void_credit_sale(
    db: Session,
    *,
    user_id: int,
    sale_id: int,
    reason: str | None = None,
    as_of_date: date | None = None,
) -> CreditSaleResponse:
    """
    Safely reverse an erroneous credit sale without deleting financial history.

    Refuses if active subsequent repayments exist so repayment history is never orphaned
    or invalidated. Atomically voids any active initial payment on the same open day.
    """
    effective_as_of = as_of_date or date.today()
    acquire_user_day_lock(db, user_id=user_id, business_dates=[])

    sale = db.scalar(
        select(CreditSale)
        .where(CreditSale.id == sale_id, CreditSale.user_id == user_id)
        .with_for_update()
    )
    if sale is None:
        raise CreditSaleNotFoundError("Credit sale not found.")
    if sale.status == CreditRecordStatus.VOIDED.value:
        raise CreditConflictError("This credit sale has already been reversed.", code="CREDIT_SALE_VOIDED")

    sale_tx = db.scalar(
        select(Transaction)
        .where(Transaction.id == sale.transaction_id, Transaction.user_id == user_id)
        .with_for_update()
    )
    if sale_tx is None:
        raise CreditSaleNotFoundError("Linked credit sale transaction not found.")

    active_repay_rows = db.execute(
        select(CreditRepayment, Transaction)
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.credit_sale_id == sale.id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
        )
        .with_for_update()
    ).all()

    subsequent_active = [rep for rep, _rtx in active_repay_rows if not rep.is_initial_payment]
    if subsequent_active:
        raise CreditConflictError(
            "Reverse active repayments on this credit sale before reversing the sale itself.",
            code="CREDIT_SALE_HAS_REPAYMENTS",
        )

    dates_to_check = [sale_tx.business_date] + [rtx.business_date for _rep, rtx in active_repay_rows]
    ensure_days_open(db, user_id=user_id, business_dates=dates_to_check)

    now_utc = datetime.now(UTC)
    sale.status = CreditRecordStatus.VOIDED.value
    sale.voided_at = now_utc
    sale.void_reason = reason
    sale_tx.status = TransactionStatus.VOIDED.value

    for rep, rtx in active_repay_rows:
        rep.status = CreditRecordStatus.VOIDED.value
        rep.voided_at = now_utc
        rep.void_reason = reason or "Reversed with parent credit sale"
        rtx.status = TransactionStatus.VOIDED.value

    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise

    return get_credit_sale(db, user_id=user_id, sale_id=sale.id, as_of_date=effective_as_of)


def record_repayment(
    db: Session,
    *,
    user_id: int,
    sale_id: int,
    payload: CreditRepaymentCreate,
    idempotency_key: uuid.UUID | None = None,
) -> CreditRepaymentCreateResult:
    """
    Atomically record a partial or full repayment against an active CreditSale.

    Uses consistent User -> DailyClosing -> CreditSale row locking so concurrent repayments
    can never overpay a debt or create negative outstanding balances.
    """
    request_hash = compute_repayment_request_hash(sale_id, payload) if idempotency_key else None

    def _execute() -> CreditRepaymentCreateResult:
        acquire_user_day_lock(db, user_id=user_id, business_dates=[])
        if idempotency_key is not None:
            existing_key = db.scalar(
                select(CreditIdempotencyKey).where(
                    CreditIdempotencyKey.user_id == user_id,
                    CreditIdempotencyKey.operation
                    == CreditIdempotencyOperation.CREDIT_REPAYMENT_CREATE.value,
                    CreditIdempotencyKey.idempotency_key == idempotency_key,
                )
            )
            if existing_key is not None:
                if existing_key.request_hash != request_hash:
                    db.rollback()
                    raise CreditIdempotencyConflictError(
                        "Idempotency-Key has already been used with a different repayment payload.",
                        code="IDEMPOTENCY_PAYLOAD_MISMATCH",
                    )
                if existing_key.credit_repayment_id is None:
                    db.rollback()
                    raise CreditIdempotencyConflictError(
                        "The repayment created with this Idempotency-Key is no longer available.",
                        code="IDEMPOTENCY_TRANSACTION_DELETED",
                    )
                row = db.execute(
                    select(CreditRepayment, Transaction, Customer.id, Customer.name)
                    .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
                    .join(
                        CreditSale,
                        (CreditSale.id == CreditRepayment.credit_sale_id)
                        & (CreditSale.user_id == CreditRepayment.user_id),
                    )
                    .join(
                        Customer,
                        (Customer.id == CreditSale.customer_id)
                        & (Customer.user_id == CreditSale.user_id),
                    )
                    .where(
                        CreditRepayment.user_id == user_id,
                        CreditRepayment.id == existing_key.credit_repayment_id,
                    )
                ).one_or_none()
                if row is None:
                    db.rollback()
                    raise CreditIdempotencyConflictError(
                        "The repayment created with this Idempotency-Key is no longer available.",
                        code="IDEMPOTENCY_TRANSACTION_DELETED",
                    )
                rep, rtx, cust_id, cust_name = row
                resp = _serialize_repayment(rep, rtx, cust_id, cust_name)
                db.rollback()
                return CreditRepaymentCreateResult(repayment=resp, replayed=True)

        # Enforce closed-day restriction strictly on the repayment's own business date.
        # Prior closed credit-sale days remain untouched and immutable.
        ensure_days_open(db, user_id=user_id, business_dates=[payload.business_date])

        sale = db.scalar(
            select(CreditSale)
            .where(CreditSale.id == sale_id, CreditSale.user_id == user_id)
            .with_for_update()
        )
        if sale is None:
            db.rollback()
            raise CreditSaleNotFoundError("Credit sale not found.")
        if sale.status == CreditRecordStatus.VOIDED.value:
            db.rollback()
            raise CreditConflictError(
                "Cannot record a repayment against a reversed credit sale.",
                code="CREDIT_SALE_VOIDED",
            )

        sale_tx = db.scalar(
            select(Transaction)
            .where(Transaction.id == sale.transaction_id, Transaction.user_id == user_id)
            .with_for_update()
        )
        if sale_tx is None:
            db.rollback()
            raise CreditSaleNotFoundError("Linked credit sale transaction not found.")

        if payload.business_date < sale_tx.business_date:
            db.rollback()
            raise CreditValidationError(
                "Repayment business date cannot be earlier than the credit sale date.",
                code="REPAYMENT_BEFORE_SALE_DATE",
            )

        customer = db.scalar(
            select(Customer).where(Customer.id == sale.customer_id, Customer.user_id == user_id)
        )
        if customer is None:
            db.rollback()
            raise CustomerNotFoundError("Customer not found.")

        total_paid = quantize_money(
            db.scalar(
                select(func.coalesce(func.sum(Transaction.amount), ZERO))
                .select_from(CreditRepayment)
                .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
                .where(
                    CreditRepayment.user_id == user_id,
                    CreditRepayment.credit_sale_id == sale.id,
                    CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
                    Transaction.status == TransactionStatus.COMPLETED.value,
                )
            )
        )
        outstanding = quantize_money(sale_tx.amount - total_paid)
        if outstanding <= ZERO:
            db.rollback()
            raise CreditConflictError(
                "This credit sale is already fully settled.",
                code="CREDIT_SALE_SETTLED",
            )
        if payload.amount > outstanding:
            db.rollback()
            raise CreditConflictError(
                f"Repayment amount ({payload.amount:.2f}) exceeds remaining balance ({outstanding:.2f}).",
                code="REPAYMENT_EXCEEDS_BALANCE",
            )

        description = (
            payload.description
            if payload.description
            else f"Repayment from {customer.name} — {sale_tx.description}"[:255]
        )
        repay_tx = Transaction(
            user_id=user_id,
            business_date=payload.business_date,
            transaction_time=payload.transaction_time,
            entry_kind=EntryKind.CREDIT_REPAYMENT.value,
            type=TransactionType.COLLECTION.value,
            amount=payload.amount,
            description=description,
            category="Credit repayment",
            payment_method=payload.payment_method.value,
            status=TransactionStatus.COMPLETED.value,
        )
        db.add(repay_tx)
        db.flush()

        repayment = CreditRepayment(
            user_id=user_id,
            credit_sale_id=sale.id,
            transaction_id=repay_tx.id,
            is_initial_payment=False,
            status=CreditRecordStatus.ACTIVE.value,
        )
        db.add(repayment)
        db.flush()

        if idempotency_key is not None and request_hash is not None:
            db.add(
                CreditIdempotencyKey(
                    user_id=user_id,
                    operation=CreditIdempotencyOperation.CREDIT_REPAYMENT_CREATE.value,
                    idempotency_key=idempotency_key,
                    request_hash=request_hash,
                    credit_sale_id=None,
                    credit_repayment_id=repayment.id,
                )
            )

        db.commit()
        db.refresh(repayment)
        db.refresh(repay_tx)
        resp = _serialize_repayment(repayment, repay_tx, customer.id, customer.name)
        return CreditRepaymentCreateResult(repayment=resp, replayed=False)

    try:
        return _execute()
    except IntegrityError as exc:
        db.rollback()
        if idempotency_key is not None and _is_credit_idempotency_unique_violation(exc):
            return _execute()
        raise
    except BaseException:
        db.rollback()
        raise


def void_repayment(
    db: Session,
    *,
    user_id: int,
    repayment_id: int,
    reason: str | None = None,
) -> CreditRepaymentResponse:
    """Safely reverse a repayment while its business day is open, preserving full audit trail."""
    acquire_user_day_lock(db, user_id=user_id, business_dates=[])

    row = db.execute(
        select(CreditRepayment, Transaction, Customer.id, Customer.name)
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
        .where(CreditRepayment.user_id == user_id, CreditRepayment.id == repayment_id)
        .with_for_update()
    ).one_or_none()
    if row is None:
        raise CreditRepaymentNotFoundError("Repayment not found.")

    repayment, repay_tx, cust_id, cust_name = row
    if repayment.status == CreditRecordStatus.VOIDED.value:
        raise CreditConflictError("This repayment has already been reversed.", code="REPAYMENT_VOIDED")

    ensure_days_open(db, user_id=user_id, business_dates=[repay_tx.business_date])

    repayment.status = CreditRecordStatus.VOIDED.value
    repayment.voided_at = datetime.now(UTC)
    repayment.void_reason = reason
    repay_tx.status = TransactionStatus.VOIDED.value

    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        raise

    db.refresh(repayment)
    db.refresh(repay_tx)
    return _serialize_repayment(repayment, repay_tx, cust_id, cust_name)


def get_credit_summary(
    db: Session,
    *,
    user_id: int,
    as_of_date: date,
    period: Literal["day", "7d", "30d"] = "day",
) -> CreditSummaryResponse:
    """Compute customer credit KPI summary for the selected date and period."""
    span_days = 1 if period == "day" else 7 if period == "7d" else 30
    period_start = as_of_date - timedelta(days=span_days - 1)
    period_end = as_of_date

    total_outstanding_as_of = calculate_outstanding_credit(
        db,
        user_id=user_id,
        as_of_date=as_of_date,
    )
    total_outstanding_current = calculate_outstanding_credit(
        db,
        user_id=user_id,
        as_of_date=None,
    )

    credit_issued = quantize_money(
        db.scalar(
            select(func.coalesce(func.sum(Transaction.amount), ZERO))
            .select_from(CreditSale)
            .join(Transaction, Transaction.id == CreditSale.transaction_id)
            .where(
                CreditSale.user_id == user_id,
                CreditSale.status == CreditRecordStatus.ACTIVE.value,
                Transaction.status == TransactionStatus.COMPLETED.value,
                Transaction.business_date >= period_start,
                Transaction.business_date <= period_end,
            )
        )
    )

    from sqlalchemy import case

    repay_row = db.execute(
        select(
            func.coalesce(
                func.sum(case((CreditRepayment.is_initial_payment.is_(True), Transaction.amount), else_=ZERO)),
                ZERO,
            ).label("initial_total"),
            func.coalesce(
                func.sum(case((CreditRepayment.is_initial_payment.is_(False), Transaction.amount), else_=ZERO)),
                ZERO,
            ).label("subsequent_total"),
            func.coalesce(
                func.sum(case((Transaction.payment_method == PaymentMethod.CASH.value, Transaction.amount), else_=ZERO)),
                ZERO,
            ).label("cash_total"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            Transaction.payment_method.in_(
                                [PaymentMethod.CARD.value, PaymentMethod.MOBILE_MONEY.value]
                            ),
                            Transaction.amount,
                        ),
                        else_=ZERO,
                    )
                ),
                ZERO,
            ).label("digital_total"),
        )
        .select_from(CreditRepayment)
        .join(CreditSale, CreditSale.id == CreditRepayment.credit_sale_id)
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
            Transaction.business_date >= period_start,
            Transaction.business_date <= period_end,
        )
    ).one()

    initial_total = quantize_money(repay_row.initial_total)
    subsequent_total = quantize_money(repay_row.subsequent_total)
    repayments_total = quantize_money(initial_total + subsequent_total)
    new_unpaid_credit = quantize_money(max(ZERO, credit_issued - initial_total))

    # Outstanding customer & overdue counts as of as_of_date (single query)
    paid_as_of_subq = (
        select(
            CreditRepayment.credit_sale_id.label("sale_id"),
            func.coalesce(func.sum(Transaction.amount), ZERO).label("paid_as_of"),
        )
        .join(Transaction, Transaction.id == CreditRepayment.transaction_id)
        .where(
            CreditRepayment.user_id == user_id,
            CreditRepayment.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
            Transaction.business_date <= as_of_date,
        )
        .group_by(CreditRepayment.credit_sale_id)
        .subquery()
    )
    outstanding_expr = Transaction.amount - func.coalesce(paid_as_of_subq.c.paid_as_of, ZERO)
    is_owing = outstanding_expr > ZERO
    is_overdue = is_owing & CreditSale.due_date.is_not(None) & (CreditSale.due_date < as_of_date)

    counts_row = db.execute(
        select(
            func.count(func.distinct(case((is_owing, CreditSale.customer_id), else_=None))).label(
                "customers_owing"
            ),
            func.coalesce(func.sum(case((is_overdue, outstanding_expr), else_=ZERO)), ZERO).label(
                "overdue_balance"
            ),
            func.count(case((is_overdue, CreditSale.id), else_=None)).label("overdue_sale_count"),
            func.count(func.distinct(case((is_overdue, CreditSale.customer_id), else_=None))).label(
                "overdue_customer_count"
            ),
        )
        .select_from(CreditSale)
        .join(Transaction, Transaction.id == CreditSale.transaction_id)
        .outerjoin(paid_as_of_subq, paid_as_of_subq.c.sale_id == CreditSale.id)
        .where(
            CreditSale.user_id == user_id,
            CreditSale.status == CreditRecordStatus.ACTIVE.value,
            Transaction.status == TransactionStatus.COMPLETED.value,
            Transaction.business_date <= as_of_date,
        )
    ).one()

    return CreditSummaryResponse(
        as_of_date=as_of_date,
        period=period,
        period_start=period_start,
        period_end=period_end,
        total_outstanding_as_of=total_outstanding_as_of,
        total_outstanding_current=total_outstanding_current,
        credit_issued_in_period=credit_issued,
        new_unpaid_credit_in_period=new_unpaid_credit,
        initial_payments_in_period=initial_total,
        repayments_received_in_period=repayments_total,
        subsequent_repayments_in_period=subsequent_total,
        repayments_cash_in_period=quantize_money(repay_row.cash_total),
        repayments_digital_in_period=quantize_money(repay_row.digital_total),
        customers_with_outstanding=int(counts_row.customers_owing or 0),
        overdue_balance=quantize_money(counts_row.overdue_balance),
        overdue_sale_count=int(counts_row.overdue_sale_count or 0),
        overdue_customer_count=int(counts_row.overdue_customer_count or 0),
    )

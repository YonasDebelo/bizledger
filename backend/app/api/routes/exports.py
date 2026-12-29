from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.transaction import EntryKind, EntryScope, PaymentMethod, TransactionType
from app.models.user import User
from app.services.export_service import (
    ExportLimitExceededError,
    export_credit_csv,
    export_transactions_csv,
)

router = APIRouter(prefix="/api/exports", tags=["exports"])


def _csv_response(content: bytes, filename: str) -> Response:
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/transactions.csv")
def download_transactions_csv(
    business_date: date | None = Query(default=None),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    search: str | None = Query(default=None, max_length=120),
    entry_scope: EntryScope = Query(default=EntryScope.ALL),
    entry_kind: EntryKind | None = Query(default=None),
    type: TransactionType | None = Query(default=None),
    payment_method: PaymentMethod | None = Query(default=None),
    digital_only: bool = Query(default=False),
    include_voided: bool = Query(default=True),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    if start_date is not None and end_date is not None and start_date > end_date:
        return JSONResponse(
            status_code=422,
            content={
                "detail": "Start date cannot be later than end date.",
                "code": "INVALID_DATE_RANGE",
            },
        )
    try:
        csv_bytes = export_transactions_csv(
            db,
            user_id=current_user.id,
            business_date=business_date,
            start_date=start_date,
            end_date=end_date,
            search=search,
            entry_scope=entry_scope,
            entry_kind=entry_kind,
            tx_type=type,
            payment_method=payment_method,
            digital_only=digital_only,
            include_voided=include_voided,
        )
    except ExportLimitExceededError as exc:
        return JSONResponse(
            status_code=413,
            content={"detail": str(exc), "code": "EXPORT_LIMIT_EXCEEDED"},
        )

    if business_date is not None:
        filename = f"bizledger-transactions-{business_date.isoformat()}.csv"
    elif start_date is not None or end_date is not None:
        start_part = start_date.isoformat() if start_date else "start"
        end_part = end_date.isoformat() if end_date else "end"
        filename = f"bizledger-transactions-{start_part}-to-{end_part}.csv"
    else:
        filename = "bizledger-transactions-all.csv"
    return _csv_response(csv_bytes, filename)


@router.get("/credit.csv")
def download_credit_csv(
    view: Literal["balances", "sales", "repayments"] = Query(default="balances"),
    customer_id: int | None = Query(default=None, ge=1),
    as_of: date | None = Query(default=None),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    status_filter: str = Query(default="all", alias="status", max_length=20),
    search: str | None = Query(default=None, max_length=120),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    if start_date is not None and end_date is not None and start_date > end_date:
        return JSONResponse(
            status_code=422,
            content={
                "detail": "Start date cannot be later than end date.",
                "code": "INVALID_DATE_RANGE",
            },
        )
    try:
        csv_bytes = export_credit_csv(
            db,
            user_id=current_user.id,
            view=view,
            customer_id=customer_id,
            as_of_date=as_of,
            start_date=start_date,
            end_date=end_date,
            status_filter=status_filter,
            search=search,
        )
    except ExportLimitExceededError as exc:
        return JSONResponse(
            status_code=413,
            content={"detail": str(exc), "code": "EXPORT_LIMIT_EXCEEDED"},
        )

    date_suffix = as_of.isoformat() if as_of else "current"
    cust_suffix = f"-customer-{customer_id}" if customer_id else ""
    filename = f"bizledger-credit-{view}{cust_suffix}-{date_suffix}.csv"
    return _csv_response(csv_bytes, filename)

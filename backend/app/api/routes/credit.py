from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_current_user_for_mutation
from app.api.routes.transactions import parse_idempotency_key
from app.core.database import get_db
from app.models.user import User
from app.schemas.credit import (
    CreditRepaymentCreate,
    CreditRepaymentResponse,
    CreditSaleCreate,
    CreditSaleListResponse,
    CreditSaleResponse,
    CreditSaleUpdate,
    CreditSummaryResponse,
    CustomerCreate,
    CustomerDetailResponse,
    CustomerListResponse,
    CustomerSummaryResponse,
    CustomerUpdate,
    VoidReasonRequest,
)
from app.services.closing_service import BusinessDayClosedError
from app.services.credit_service import (
    CreditConflictError,
    CreditRepaymentNotFoundError,
    CreditSaleNotFoundError,
    CreditValidationError,
    CustomerNotFoundError,
    create_credit_sale,
    create_customer,
    get_credit_sale,
    get_credit_summary,
    get_customer_detail,
    list_credit_sales,
    list_customers,
    record_repayment,
    update_credit_sale,
    update_customer,
    void_credit_sale,
    void_repayment,
)

router = APIRouter(prefix="/api/credit", tags=["credit"])


def _conflict(message: str, code: str) -> JSONResponse:
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={"detail": message, "code": code},
    )


def _unprocessable(message: str, code: str) -> JSONResponse:
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={"detail": message, "code": code},
    )


@router.get("/summary", response_model=CreditSummaryResponse)
def read_credit_summary(
    business_date: date = Query(..., alias="date"),
    period: Literal["day", "7d", "30d"] = Query(default="day"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CreditSummaryResponse:
    return get_credit_summary(
        db,
        user_id=current_user.id,
        as_of_date=business_date,
        period=period,
    )


@router.get("/customers", response_model=CustomerListResponse)
def list_user_customers(
    search: str | None = Query(default=None, max_length=120),
    status_filter: Literal["all", "owing", "overdue", "settled"] = Query(default="all", alias="status"),
    as_of: date | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CustomerListResponse:
    items, total = list_customers(
        db,
        user_id=current_user.id,
        search=search,
        status_filter=status_filter,
        as_of_date=as_of,
        page=page,
        page_size=page_size,
    )
    return CustomerListResponse.build(items=items, total=total, page=page, page_size=page_size)


@router.post("/customers", response_model=CustomerSummaryResponse, status_code=status.HTTP_201_CREATED)
def create_user_customer(
    payload: CustomerCreate,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> CustomerSummaryResponse:
    return create_customer(db, user_id=current_user.id, payload=payload)


@router.get("/customers/{customer_id}", response_model=CustomerDetailResponse)
def read_user_customer(
    customer_id: int,
    as_of: date | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CustomerDetailResponse:
    try:
        return get_customer_detail(
            db,
            user_id=current_user.id,
            customer_id=customer_id,
            as_of_date=as_of,
        )
    except CustomerNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.put("/customers/{customer_id}", response_model=CustomerSummaryResponse)
def update_user_customer(
    customer_id: int,
    payload: CustomerUpdate,
    as_of: date | None = Query(default=None),
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> CustomerSummaryResponse:
    try:
        return update_customer(
            db,
            user_id=current_user.id,
            customer_id=customer_id,
            payload=payload,
            as_of_date=as_of,
        )
    except CustomerNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get("/sales", response_model=CreditSaleListResponse)
def list_user_credit_sales(
    customer_id: int | None = Query(default=None, ge=1),
    status_filter: Literal["all", "active", "settled", "overdue", "voided"] = Query(
        default="all", alias="status"
    ),
    business_date: date | None = Query(default=None),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    as_of: date | None = Query(default=None),
    search: str | None = Query(default=None, max_length=120),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CreditSaleListResponse:
    items, total = list_credit_sales(
        db,
        user_id=current_user.id,
        customer_id=customer_id,
        status_filter=status_filter,
        business_date=business_date,
        start_date=start_date,
        end_date=end_date,
        as_of_date=as_of,
        search=search,
        page=page,
        page_size=page_size,
    )
    return CreditSaleListResponse.build(items=items, total=total, page=page, page_size=page_size)


@router.get("/sales/{sale_id}", response_model=CreditSaleResponse)
def read_user_credit_sale(
    sale_id: int,
    as_of: date | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CreditSaleResponse:
    try:
        return get_credit_sale(
            db,
            user_id=current_user.id,
            sale_id=sale_id,
            as_of_date=as_of,
        )
    except CreditSaleNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.post("/sales", response_model=CreditSaleResponse, status_code=status.HTTP_201_CREATED)
def create_user_credit_sale(
    payload: CreditSaleCreate,
    request: Request,
    response: Response,
    as_of: date | None = Query(default=None),
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> CreditSaleResponse | JSONResponse:
    idempotency_key = parse_idempotency_key(request)
    try:
        result = create_credit_sale(
            db,
            user_id=current_user.id,
            payload=payload,
            idempotency_key=idempotency_key,
            as_of_date=as_of,
        )
    except CustomerNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except BusinessDayClosedError as exc:
        return _conflict(str(exc), "BUSINESS_DAY_CLOSED")
    except CreditConflictError as exc:
        return _conflict(str(exc), exc.code)
    except CreditValidationError as exc:
        return _unprocessable(str(exc), exc.code)

    if result.replayed:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotency-Replayed"] = "true"
    else:
        response.status_code = status.HTTP_201_CREATED
    return result.sale


@router.patch("/sales/{sale_id}", response_model=CreditSaleResponse)
def update_user_credit_sale(
    sale_id: int,
    payload: CreditSaleUpdate,
    as_of: date | None = Query(default=None),
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> CreditSaleResponse | JSONResponse:
    try:
        return update_credit_sale(
            db,
            user_id=current_user.id,
            sale_id=sale_id,
            payload=payload,
            as_of_date=as_of,
        )
    except CreditSaleNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except BusinessDayClosedError as exc:
        return _conflict(str(exc), "BUSINESS_DAY_CLOSED")
    except CreditConflictError as exc:
        return _conflict(str(exc), exc.code)
    except CreditValidationError as exc:
        return _unprocessable(str(exc), exc.code)


@router.post("/sales/{sale_id}/void", response_model=CreditSaleResponse)
def void_user_credit_sale(
    sale_id: int,
    payload: VoidReasonRequest | None = None,
    as_of: date | None = Query(default=None),
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> CreditSaleResponse | JSONResponse:
    try:
        return void_credit_sale(
            db,
            user_id=current_user.id,
            sale_id=sale_id,
            reason=payload.reason if payload else None,
            as_of_date=as_of,
        )
    except CreditSaleNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except BusinessDayClosedError as exc:
        return _conflict(str(exc), "BUSINESS_DAY_CLOSED")
    except CreditConflictError as exc:
        return _conflict(str(exc), exc.code)


@router.post(
    "/sales/{sale_id}/repayments",
    response_model=CreditRepaymentResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_user_repayment(
    sale_id: int,
    payload: CreditRepaymentCreate,
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> CreditRepaymentResponse | JSONResponse:
    idempotency_key = parse_idempotency_key(request)
    try:
        result = record_repayment(
            db,
            user_id=current_user.id,
            sale_id=sale_id,
            payload=payload,
            idempotency_key=idempotency_key,
        )
    except (CreditSaleNotFoundError, CustomerNotFoundError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except BusinessDayClosedError as exc:
        return _conflict(str(exc), "BUSINESS_DAY_CLOSED")
    except CreditConflictError as exc:
        return _conflict(str(exc), exc.code)
    except CreditValidationError as exc:
        return _unprocessable(str(exc), exc.code)

    if result.replayed:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotency-Replayed"] = "true"
    else:
        response.status_code = status.HTTP_201_CREATED
    return result.repayment


@router.post("/repayments/{repayment_id}/void", response_model=CreditRepaymentResponse)
def void_user_repayment(
    repayment_id: int,
    payload: VoidReasonRequest | None = None,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> CreditRepaymentResponse | JSONResponse:
    try:
        return void_repayment(
            db,
            user_id=current_user.id,
            repayment_id=repayment_id,
            reason=payload.reason if payload else None,
        )
    except CreditRepaymentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except BusinessDayClosedError as exc:
        return _conflict(str(exc), "BUSINESS_DAY_CLOSED")
    except CreditConflictError as exc:
        return _conflict(str(exc), exc.code)

"""Public interactive demo mode routes (strictly gated by server-side DEMO_MODE)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import logging
import re
import secrets
import uuid

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.deps import (
    get_client_ip,
    get_current_user_for_mutation,
    get_rate_limiter,
    get_request_settings,
    validate_request_origin,
)
from app.api.errors import CodedHTTPException
from app.api.routes.auth import clear_auth_cookies, set_auth_cookies
from app.core.database import get_db
from app.core.rate_limiter import RateLimitExceededError, RedisUnavailableError
from app.core.security import decode_access_token
from app.models.user import User
from app.schemas.auth import UserPublic
from app.services.demo_service import (
    DemoCapacityReachedError,
    DemoWorkspaceNotFoundError,
    create_demo_workspace,
    purge_demo_workspace,
    reset_demo_workspace,
)

router = APIRouter(prefix="/api/demo", tags=["demo"])
_logger = logging.getLogger(__name__)
DEMO_INIT_COOKIE_NAME = "demo_init_nonce"
_DEMO_INIT_COOKIE_PATH = "/api/demo"
_NONCE_PATTERN = re.compile(r"^[A-Za-z0-9_-]{32,128}$")


class DemoStatusResponse(BaseModel):
    demo_mode: bool
    registration_enabled: bool
    session_ttl_minutes: int | None = None


class DemoActionResponse(BaseModel):
    detail: str
    reference_date: str | None = None


def _ensure_demo_enabled(request: Request):
    settings = get_request_settings(request)
    if not settings.DEMO_MODE:
        raise CodedHTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Demo mode is disabled.",
            code="DEMO_MODE_DISABLED",
        )
    return settings


def _parse_optional_init_key(request: Request) -> uuid.UUID | None:
    raw = request.headers.get("Idempotency-Key")
    if raw is None or not raw.strip():
        return None
    try:
        return uuid.UUID(raw.strip())
    except ValueError as exc:
        raise CodedHTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key must be a valid UUID.",
            code="INVALID_IDEMPOTENCY_KEY",
        ) from exc


def _read_valid_init_nonce(request: Request) -> str | None:
    raw = request.cookies.get(DEMO_INIT_COOKIE_NAME)
    if not raw or not _NONCE_PATTERN.fullmatch(raw):
        return None
    return raw


def _set_init_nonce_cookie(response: Response, settings, nonce: str) -> None:
    response.set_cookie(
        key=DEMO_INIT_COOKIE_NAME,
        value=nonce,
        max_age=settings.DEMO_SESSION_EXPIRE_MINUTES * 60,
        httponly=True,
        secure=settings.effective_cookie_secure,
        samesite=settings.COOKIE_SAMESITE,
        path=_DEMO_INIT_COOKIE_PATH,
    )


def _derive_bound_init_key(*, secret: str, nonce: str, init_key: uuid.UUID) -> uuid.UUID:
    """Bind a client-supplied Idempotency-Key to a server-issued HttpOnly browser nonce."""
    digest = hmac.new(
        secret.encode("utf-8"),
        f"bizledger:demo-init:v1:{nonce}:{init_key}".encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return uuid.UUID(bytes=digest[:16])


def _resolve_existing_active_demo_user(request: Request, db: Session, settings) -> User | None:
    token = request.cookies.get(settings.ACCESS_COOKIE_NAME)
    if not token:
        return None
    try:
        user_id = decode_access_token(token)
    except ValueError:
        return None
    user = db.get(User, user_id)
    if (
        user is not None
        and user.is_demo
        and user.demo_expires_at is not None
        and user.demo_expires_at > datetime.now(UTC)
    ):
        return user
    return None


@router.get("/status", response_model=DemoStatusResponse)
def get_demo_status(request: Request, response: Response) -> DemoStatusResponse:
    """Return safe public runtime flags and issue a browser-bound demo init nonce when enabled."""
    settings = get_request_settings(request)
    if settings.DEMO_MODE and _read_valid_init_nonce(request) is None:
        _set_init_nonce_cookie(response, settings, secrets.token_urlsafe(32))
    return DemoStatusResponse(
        demo_mode=settings.DEMO_MODE,
        registration_enabled=not settings.DEMO_MODE,
        session_ttl_minutes=settings.DEMO_SESSION_EXPIRE_MINUTES if settings.DEMO_MODE else None,
    )


@router.post("/session", response_model=UserPublic, status_code=status.HTTP_201_CREATED)
async def launch_demo_session(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> User:
    """
    Create and seed an isolated temporary demo workspace, or return the caller's
    existing valid demo workspace without duplicating data.
    """
    settings = _ensure_demo_enabled(request)
    validate_request_origin(request)
    init_key = _parse_optional_init_key(request)
    init_nonce = _read_valid_init_nonce(request)
    bound_init_key: uuid.UUID | None = None
    if init_key is not None and init_nonce is not None:
        bound_init_key = _derive_bound_init_key(
            secret=settings.JWT_SECRET_KEY,
            nonce=init_nonce,
            init_key=init_key,
        )

    existing_user = await run_in_threadpool(_resolve_existing_active_demo_user, request, db, settings)
    if existing_user is not None:
        response.status_code = status.HTTP_200_OK
        response.headers["X-Demo-Reused"] = "true"
        remaining_seconds = max(
            60,
            int((existing_user.demo_expires_at - datetime.now(UTC)).total_seconds()),
        )
        set_auth_cookies(
            response,
            user_id=existing_user.id,
            remember_me=False,
            settings=settings,
            ttl_override=timedelta(seconds=remaining_seconds),
        )
        return existing_user

    limiter = get_rate_limiter(request)
    if limiter is not None:
        client_ip = get_client_ip(request)
        try:
            await limiter.check_demo_create_ip(client_ip)
        except RateLimitExceededError as exc:
            retry_after = max(1, int(exc.retry_after_seconds))
            raise CodedHTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many demo sessions started. Please try again later.",
                code="DEMO_RATE_LIMITED",
                headers={"Retry-After": str(retry_after)},
            ) from exc
        except RedisUnavailableError as exc:
            _logger.warning("Demo rate limiter unavailable (%s).", type(exc).__name__)
            raise CodedHTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Demo service is temporarily unavailable. Please try again shortly.",
                code="DEMO_UNAVAILABLE",
            ) from exc

    try:
        user, reused, _stats = await run_in_threadpool(
            create_demo_workspace,
            db,
            settings=settings,
            init_key=bound_init_key,
        )
    except DemoCapacityReachedError as exc:
        raise CodedHTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
            code="DEMO_CAPACITY_REACHED",
        ) from exc

    if init_nonce is None:
        _set_init_nonce_cookie(response, settings, secrets.token_urlsafe(32))

    if reused:
        response.status_code = status.HTTP_200_OK
        response.headers["X-Demo-Reused"] = "true"

    remaining_seconds = max(
        60,
        int((user.demo_expires_at - datetime.now(UTC)).total_seconds())
        if user.demo_expires_at is not None
        else settings.DEMO_SESSION_EXPIRE_MINUTES * 60,
    )
    set_auth_cookies(
        response,
        user_id=user.id,
        remember_me=False,
        settings=settings,
        ttl_override=timedelta(seconds=remaining_seconds),
    )
    return user


@router.post("/reset", response_model=DemoActionResponse)
async def reset_active_demo_session(
    request: Request,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> DemoActionResponse:
    """Reset strictly the caller's own active temporary demo workspace."""
    _ensure_demo_enabled(request)
    if not current_user.is_demo:
        raise CodedHTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only demo workspaces can be reset.",
            code="DEMO_ONLY_ACTION",
        )
    try:
        stats = await run_in_threadpool(reset_demo_workspace, db, user_id=current_user.id)
    except DemoWorkspaceNotFoundError as exc:
        raise CodedHTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Demo workspace not found.",
            code="DEMO_SESSION_EXPIRED",
        ) from exc

    return DemoActionResponse(
        detail="Demo workspace reset to sample data.",
        reference_date=stats.reference_date.isoformat(),
    )


@router.post("/exit", response_model=DemoActionResponse)
async def exit_demo_session(
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user_for_mutation),
    db: Session = Depends(get_db),
) -> DemoActionResponse:
    """Delete strictly the active demo workspace (never ordinary users) and clear cookies."""
    settings = _ensure_demo_enabled(request)
    if not current_user.is_demo:
        raise CodedHTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only demo workspaces can be exited via this endpoint.",
            code="DEMO_ONLY_ACTION",
        )

    await run_in_threadpool(purge_demo_workspace, db, user_id=current_user.id)
    clear_auth_cookies(response, settings=settings)
    # Rotate the browser-bound init nonce so the next launch starts cleanly.
    _set_init_nonce_cookie(response, settings, secrets.token_urlsafe(32))
    return DemoActionResponse(detail="Demo session ended.")

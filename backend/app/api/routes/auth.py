import asyncio
from datetime import timedelta
import logging
from typing import NoReturn

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.deps import (
    get_client_ip,
    get_current_user,
    get_current_user_for_mutation,
    get_rate_limiter,
    get_request_settings,
    validate_request_origin,
)
from app.api.errors import CodedHTTPException
from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.rate_limiter import (
    InvalidReservationError,
    LoginReservation,
    RateLimitError,
    RateLimitExceededError,
    RedisRateLimiter,
    RedisUnavailableError,
)
from app.core.security import create_access_token, generate_csrf_token
from app.models.user import User
from app.schemas.auth import LoginRequest, RegisterRequest, UserPublic
from app.services.auth_service import (
    EmailAlreadyRegisteredError,
    authenticate_user,
    register_user,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])
_logger = logging.getLogger(__name__)
_CLEANUP_TIMEOUT_SECONDS = 1.0
_RATE_LIMIT_DETAIL = "Too many attempts. Please try again later."
_AUTH_UNAVAILABLE_DETAIL = "Authentication service is temporarily unavailable. Please try again later."


def _raise_rate_limit_exceeded(exc: RateLimitExceededError) -> NoReturn:
    retry_after = max(1, int(exc.retry_after_seconds))
    raise HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=_RATE_LIMIT_DETAIL,
        headers={"Retry-After": str(retry_after)},
    ) from exc


def _raise_auth_service_unavailable(*, operation: str, exc: BaseException) -> NoReturn:
    _logger.warning(
        "Authentication rate limiter unavailable during %s (%s).",
        operation,
        type(exc).__name__,
    )
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail=_AUTH_UNAVAILABLE_DETAIL,
    ) from exc


async def _authenticate_user_in_threadpool(
    db: Session,
    *,
    email: str,
    password: str,
) -> tuple[User | None, bool]:
    """Run synchronous DB/Argon2 verification in a worker thread without abandoning it on cancel."""
    auth_task = asyncio.create_task(
        run_in_threadpool(authenticate_user, db, email=email, password=password)
    )
    was_cancelled = False
    while True:
        try:
            user = await asyncio.shield(auth_task)
            return user, was_cancelled
        except asyncio.CancelledError:
            was_cancelled = True


async def _cleanup_login_reservation(
    limiter: RedisRateLimiter,
    reservation: LoginReservation,
    *,
    succeeded: bool,
    email: str,
    ip_address: str,
) -> None:
    """Best-effort shielded reservation cleanup on errors or request cancellation."""
    try:
        with anyio.CancelScope(shield=True):
            with anyio.move_on_after(_CLEANUP_TIMEOUT_SECONDS):
                await limiter.finalize_login_reservation(
                    reservation,
                    succeeded=succeeded,
                    email=email,
                    ip_address=ip_address,
                )
    except (RateLimitError, OSError, TimeoutError) as cleanup_exc:
        _logger.warning(
            "Failed to release login reservation during error cleanup (%s).",
            type(cleanup_exc).__name__,
        )
    except Exception as cleanup_exc:
        _logger.warning(
            "Unexpected error releasing login reservation during cleanup (%s).",
            type(cleanup_exc).__name__,
        )


def set_auth_cookies(
    response: Response,
    user_id: int,
    remember_me: bool,
    *,
    settings: Settings | None = None,
    ttl_override: timedelta | None = None,
) -> None:
    resolved = settings or get_settings()
    if ttl_override is not None:
        token_ttl = ttl_override
        cookie_max_age: int | None = int(token_ttl.total_seconds())
    elif remember_me:
        token_ttl = timedelta(minutes=resolved.JWT_EXPIRE_MINUTES)
        cookie_max_age = int(token_ttl.total_seconds())
    else:
        token_ttl = timedelta(minutes=resolved.JWT_SESSION_EXPIRE_MINUTES)
        cookie_max_age = None

    access_token = create_access_token(user_id=user_id, expires_delta=token_ttl)
    csrf_token = generate_csrf_token(user_id=user_id)

    response.set_cookie(
        key=resolved.ACCESS_COOKIE_NAME,
        value=access_token,
        max_age=cookie_max_age,
        httponly=True,
        secure=resolved.effective_cookie_secure,
        samesite=resolved.COOKIE_SAMESITE,
        path="/",
    )
    response.set_cookie(
        key=resolved.CSRF_COOKIE_NAME,
        value=csrf_token,
        max_age=cookie_max_age,
        httponly=False,
        secure=resolved.effective_cookie_secure,
        samesite=resolved.COOKIE_SAMESITE,
        path="/",
    )


def clear_auth_cookies(response: Response, *, settings: Settings | None = None) -> None:
    resolved = settings or get_settings()
    response.delete_cookie(
        key=resolved.ACCESS_COOKIE_NAME,
        path="/",
        secure=resolved.effective_cookie_secure,
        samesite=resolved.COOKIE_SAMESITE,
    )
    response.delete_cookie(
        key=resolved.CSRF_COOKIE_NAME,
        path="/",
        secure=resolved.effective_cookie_secure,
        samesite=resolved.COOKIE_SAMESITE,
    )


_set_auth_cookies = set_auth_cookies
_clear_auth_cookies = clear_auth_cookies


def _effective_auth_settings(request: Request) -> Settings:
    """Use explicit create_app(app_settings=...) overrides when provided, else module get_settings()."""
    if not bool(getattr(request.app.state, "uses_default_settings", True)):
        app_settings = getattr(request.app.state, "settings", None)
        if isinstance(app_settings, Settings):
            return app_settings
    return get_settings()


@router.post("/register", response_model=UserPublic, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> User:
    """Register a new store owner account and establish an authenticated cookie session."""
    validate_request_origin(request)
    settings = _effective_auth_settings(request)
    if settings.DEMO_MODE:
        raise CodedHTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Public registration is disabled in demo mode.",
            code="DEMO_REGISTRATION_DISABLED",
        )
    limiter = get_rate_limiter(request)
    if limiter is not None:
        client_ip = get_client_ip(request)
        try:
            await limiter.check_register_ip(client_ip)
        except RateLimitExceededError as exc:
            _raise_rate_limit_exceeded(exc)
        except RedisUnavailableError as exc:
            _raise_auth_service_unavailable(operation="register_ip_check", exc=exc)

    try:
        user = await run_in_threadpool(register_user, db, payload)
    except EmailAlreadyRegisteredError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc

    _set_auth_cookies(response, user_id=user.id, remember_me=False, settings=settings)
    return user


@router.post("/login", response_model=UserPublic)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> User:
    """Verify credentials and set HttpOnly access JWT and readable CSRF cookies."""
    validate_request_origin(request)
    settings = _effective_auth_settings(request)
    if settings.DEMO_MODE:
        raise CodedHTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Password login is disabled in demo mode.",
            code="DEMO_LOGIN_DISABLED",
        )
    limiter = get_rate_limiter(request)
    if limiter is None:
        user, was_cancelled = await _authenticate_user_in_threadpool(
            db,
            email=payload.email,
            password=payload.password,
        )
        if was_cancelled:
            raise asyncio.CancelledError()
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Incorrect email or password. Please try again.",
            )
        if user.is_demo:
            raise CodedHTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Demo accounts cannot sign in with a password.",
                code="DEMO_LOGIN_DISABLED",
            )
        _set_auth_cookies(response, user_id=user.id, remember_me=payload.remember_me, settings=settings)
        return user

    client_ip = get_client_ip(request)
    try:
        await limiter.check_login_ip(client_ip)
        reservation = await limiter.reserve_login_attempt(
            email=payload.email,
            ip_address=client_ip,
        )
    except RateLimitExceededError as exc:
        _raise_rate_limit_exceeded(exc)
    except RedisUnavailableError as exc:
        _raise_auth_service_unavailable(operation="login_rate_limit_acquire", exc=exc)

    finalized = False
    cleanup_succeeded = True
    try:
        user, was_cancelled = await _authenticate_user_in_threadpool(
            db,
            email=payload.email,
            password=payload.password,
        )
        cleanup_succeeded = user is not None
        if was_cancelled:
            raise asyncio.CancelledError()

        finalized = True
        try:
            await limiter.finalize_login_reservation(
                reservation,
                succeeded=(user is not None),
                email=payload.email,
                ip_address=client_ip,
            )
        except (RedisUnavailableError, InvalidReservationError) as exc:
            _raise_auth_service_unavailable(operation="login_reservation_finalize", exc=exc)
    except BaseException:
        if not finalized:
            finalized = True
            await _cleanup_login_reservation(
                limiter,
                reservation,
                succeeded=cleanup_succeeded,
                email=payload.email,
                ip_address=client_ip,
            )
        raise

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password. Please try again.",
        )
    if user.is_demo:
        raise CodedHTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Demo accounts cannot sign in with a password.",
            code="DEMO_LOGIN_DISABLED",
        )

    _set_auth_cookies(response, user_id=user.id, remember_me=payload.remember_me, settings=settings)
    return user


@router.post("/logout")
def logout(
    request: Request,
    response: Response,
    _current_user: User = Depends(get_current_user_for_mutation),
) -> dict[str, str]:
    """Clear authentication and CSRF cookies for the current session."""
    _clear_auth_cookies(response, settings=_effective_auth_settings(request))
    return {"detail": "Logged out successfully."}


@router.get("/me", response_model=UserPublic)
def get_me(current_user: User = Depends(get_current_user)) -> User:
    """Return safe public profile fields for the currently authenticated user."""
    return current_user

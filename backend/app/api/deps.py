import logging
from urllib.parse import urlsplit

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limiter import RedisRateLimiter, normalize_ip
from app.core.security import decode_access_token, verify_csrf_token
from app.models.user import User

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_AUTH_UNAVAILABLE_DETAIL = "Authentication service is temporarily unavailable. Please try again later."
_logger = logging.getLogger(__name__)


def _extract_origin(raw_url: str) -> str | None:
    parts = urlsplit(raw_url.strip())
    if not parts.scheme or not parts.netloc:
        return None
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}"


def validate_request_origin(request: Request) -> None:
    """Validate Origin or Referer headers (when present) strictly against configured CORS_ORIGINS."""
    settings = get_settings()
    allowed_origins = {origin.rstrip("/").lower() for origin in settings.CORS_ORIGINS}

    origin = request.headers.get("origin")
    if origin is not None:
        parsed_origin = _extract_origin(origin)
        if not parsed_origin or parsed_origin not in allowed_origins:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Request origin is not allowed.",
            )
        return

    referer = request.headers.get("referer")
    if referer is not None:
        parsed_referer = _extract_origin(referer)
        if not parsed_referer or parsed_referer not in allowed_origins:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Request referer is not allowed.",
            )


def get_current_user(
    request: Request,
    db: Session = Depends(get_db),
) -> User:
    """Resolve and verify the authenticated User exclusively from the HttpOnly access cookie."""
    settings = get_settings()
    token = request.cookies.get(settings.ACCESS_COOKIE_NAME)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated.",
        )

    try:
        user_id = decode_access_token(token)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session.",
        ) from exc

    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user no longer exists.",
        )
    return user


def get_current_user_for_mutation(
    request: Request,
    current_user: User = Depends(get_current_user),
) -> User:
    """Require verified session cookie plus Origin and signed double-submit CSRF validation."""
    if request.method.upper() in MUTATING_METHODS:
        validate_request_origin(request)
        settings = get_settings()
        cookie_token = request.cookies.get(settings.CSRF_COOKIE_NAME)
        header_token = request.headers.get(settings.CSRF_HEADER_NAME)
        if not verify_csrf_token(cookie_token, header_token, user_id=current_user.id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Missing or invalid CSRF token.",
            )
    return current_user


def get_rate_limiter(request: Request) -> RedisRateLimiter | None:
    """Resolve the application-scoped rate limiter when rate limiting is enabled."""
    if not bool(getattr(request.app.state, "rate_limit_enabled", False)):
        return None
    limiter = getattr(request.app.state, "rate_limiter", None)
    if limiter is None:
        _logger.warning("Rate limiter requested while enabled, but application limiter is missing.")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_AUTH_UNAVAILABLE_DETAIL,
        )
    return limiter


def get_client_ip(request: Request) -> str:
    """Extract and normalize the trusted client IP from ASGI scope without trusting raw headers."""
    client = request.client
    raw_host = client.host if client is not None else ""
    try:
        return normalize_ip(raw_host)
    except ValueError:
        _logger.warning("Client IP address is missing or invalid for rate-limited request.")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_AUTH_UNAVAILABLE_DETAIL,
        ) from None

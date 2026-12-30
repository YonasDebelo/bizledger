from contextlib import asynccontextmanager
import logging
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.datastructures import MutableHeaders
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.api.errors import CodedHTTPException
from app.api.routes.analytics import router as analytics_router
from app.api.routes.auth import clear_auth_cookies, router as auth_router
from app.api.routes.closings import router as closings_router
from app.api.routes.credit import router as credit_router
from app.api.routes.dashboard import router as dashboard_router
from app.api.routes.demo import router as demo_router
from app.api.routes.exports import router as exports_router
from app.api.routes.transactions import router as transactions_router
from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.rate_limiter import RedisRateLimiter, create_redis_client

_DOCS_PATHS = {"/docs", "/docs/oauth2-redirect", "/redoc"}
_API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
_SPA_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self'; object-src 'none';"
)
_HSTS_VALUE = "max-age=31536000"
_IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
_STATIC_CACHE = "public, max-age=300"
_HTML_NO_CACHE = "no-cache, must-revalidate"
_logger = logging.getLogger(__name__)


def _is_api_path(path: str) -> bool:
    return path == "/api" or path.startswith("/api/")


class SecurityHeadersMiddleware:
    """
    Apply defensive HTTP security headers without overwriting existing headers.

    - X-Content-Type-Options, Referrer-Policy, and X-Frame-Options apply to all responses.
    - Strict API Content-Security-Policy applies to API/non-docs routes (dev Swagger/ReDoc
      HTML loads external/inline assets and is disabled entirely in production).
    - Strict-Transport-Security applies strictly in production over verified HTTPS requests.
    """

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        is_https = scope.get("scheme") == "https"

        async def send_with_security_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("X-Content-Type-Options", "nosniff")
                headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
                headers.setdefault("X-Frame-Options", "DENY")

                if _is_api_path(path) or (not self.settings.SERVE_SPA):
                    if self.settings.is_production or path not in _DOCS_PATHS:
                        headers.setdefault("Content-Security-Policy", _API_CSP)
                elif not self.settings.is_production and path in _DOCS_PATHS:
                    pass
                else:
                    headers.setdefault("Content-Security-Policy", _SPA_CSP)

                if self.settings.is_production and is_https:
                    headers.setdefault("Strict-Transport-Security", _HSTS_VALUE)

            await send(message)

        await self.app(scope, receive, send_with_security_headers)


class _BoundaryProtectedFastAPI(FastAPI):
    """
    FastAPI subclass that wraps ServerErrorMiddleware inside SecurityHeadersMiddleware
    and optional ProxyHeadersMiddleware so even unhandled 500 responses receive headers.
    """

    def __init__(self, *args, boundary_settings: Settings, **kwargs) -> None:
        self._boundary_settings = boundary_settings
        super().__init__(*args, **kwargs)

    def build_middleware_stack(self) -> ASGIApp:
        stack = super().build_middleware_stack()
        stack = SecurityHeadersMiddleware(stack, settings=self._boundary_settings)
        if self._boundary_settings.TRUSTED_PROXIES:
            stack = ProxyHeadersMiddleware(
                stack,
                trusted_hosts=self._boundary_settings.TRUSTED_PROXIES,
            )
        return stack


def create_app(app_settings: Settings | None = None) -> FastAPI:
    """
    Build the FastAPI application with HTTP boundary security middleware.

    Outer -> inner ASGI execution order:
      1. ProxyHeadersMiddleware (only when TRUSTED_PROXIES is non-empty; never '*')
      2. SecurityHeadersMiddleware (covers ServerErrorMiddleware 500s and all responses)
      3. ServerErrorMiddleware -> FastAPI telemetry/body-limit middlewares
      4. TrustedHostMiddleware (www_redirect=False)
      5. CORSMiddleware
      6. ExceptionMiddleware -> AsyncExitStackMiddleware -> APIRouter

    Reverse-proxy trust boundary:
      - By default (TRUSTED_PROXIES=[]), X-Forwarded-Proto / X-Forwarded-For from clients
        are ignored so attackers cannot spoof HTTPS or client IPs.
      - Behind a TLS-terminating reverse proxy (Phase 3), configure TRUSTED_PROXIES with
        the proxy's explicit IP/CIDR (never '*') and start Uvicorn without
        '--forwarded-allow-ips=*' (pass explicit proxy IPs or rely on TRUSTED_PROXIES).
    """
    resolved_settings = app_settings or get_settings()

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        redis_client: Redis | None = None
        application.state.rate_limit_enabled = resolved_settings.RATE_LIMIT_ENABLED
        application.state.redis_client = None
        application.state.rate_limiter = None
        active_exception = False
        try:
            if resolved_settings.RATE_LIMIT_ENABLED:
                redis_client = create_redis_client(resolved_settings)
                limiter = RedisRateLimiter.from_settings(
                    resolved_settings,
                    redis_client=redis_client,
                )
                application.state.redis_client = redis_client
                application.state.rate_limiter = limiter
            yield
        except BaseException:
            active_exception = True
            raise
        finally:
            application.state.rate_limiter = None
            application.state.redis_client = None
            if redis_client is not None:
                client_to_close = redis_client
                redis_client = None
                try:
                    await client_to_close.aclose()
                except Exception as close_exc:
                    if not active_exception:
                        raise
                    _logger.warning(
                        "Failed to close Redis client during error cleanup (%s).",
                        type(close_exc).__name__,
                    )

    application = _BoundaryProtectedFastAPI(
        title=resolved_settings.APP_NAME,
        version="0.1.0",
        docs_url=None if resolved_settings.is_production else "/docs",
        redoc_url=None if resolved_settings.is_production else "/redoc",
        openapi_url=None if resolved_settings.is_production else "/openapi.json",
        boundary_settings=resolved_settings,
        lifespan=lifespan,
    )
    application.state.settings = resolved_settings
    application.state.uses_default_settings = app_settings is None
    application.state.rate_limit_enabled = resolved_settings.RATE_LIMIT_ENABLED
    application.state.redis_client = None
    application.state.rate_limiter = None

    @application.exception_handler(CodedHTTPException)
    async def coded_http_exception_handler(_request: Request, exc: CodedHTTPException) -> JSONResponse:
        resp = JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail, "code": exc.code},
            headers=exc.headers,
        )
        if exc.clear_auth_cookies:
            clear_auth_cookies(resp, settings=resolved_settings)
        return resp

    # User middleware registration order is inner -> outer inside ServerErrorMiddleware.
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-CSRF-Token", "Idempotency-Key"],
        expose_headers=["Idempotency-Replayed", "Content-Disposition", "X-Demo-Reused"],
    )
    application.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=resolved_settings.ALLOWED_HOSTS,
        www_redirect=False,
    )

    application.include_router(analytics_router)
    application.include_router(auth_router)
    application.include_router(closings_router)
    application.include_router(credit_router)
    application.include_router(dashboard_router)
    application.include_router(demo_router)
    application.include_router(exports_router)
    application.include_router(transactions_router)

    @application.get("/api/health", tags=["health"])
    def health_check(db: Session = Depends(get_db)) -> dict[str, str]:
        """Verify API availability and live PostgreSQL connectivity."""
        try:
            db.execute(text("SELECT 1"))
        except SQLAlchemyError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Database connection failed",
            ) from exc
        return {"status": "ok", "database": "connected"}

    if resolved_settings.SERVE_SPA:
        spa_root = Path(resolved_settings.SPA_DIST_DIR or "").resolve()
        index_file = spa_root / "index.html"
        if not index_file.is_file():
            raise RuntimeError(
                f"SERVE_SPA is enabled, but compiled SPA entrypoint was not found at {index_file}"
            )

        @application.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
        def serve_spa(full_path: str):
            """Serve built Vite static assets and SPA history fallback without shadowing /api."""
            if _is_api_path(f"/{full_path}") or full_path == "openapi.json":
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")

            normalized = full_path.strip("/")
            if normalized:
                candidate = (spa_root / normalized).resolve()
                if not candidate.is_relative_to(spa_root):
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
                if candidate.is_file():
                    cache_control = (
                        _HTML_NO_CACHE
                        if candidate == index_file
                        else _IMMUTABLE_CACHE
                        if normalized.startswith("assets/")
                        else _STATIC_CACHE
                    )
                    return FileResponse(
                        candidate,
                        headers={"Cache-Control": cache_control},
                    )
                if normalized.startswith("assets/"):
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")

            return FileResponse(
                index_file,
                media_type="text/html; charset=utf-8",
                headers={"Cache-Control": _HTML_NO_CACHE},
            )

    return application


app = create_app()

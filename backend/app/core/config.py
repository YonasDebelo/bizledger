from functools import lru_cache
import ipaddress
import math
import re
from typing import Any
from urllib.parse import parse_qs, urlsplit

from pydantic import SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from starlette._utils import parse_host_header

_ALLOWED_ENVS = {"development", "testing", "production"}
_ALLOWED_JWT_ALGORITHMS = {"HS256", "HS384", "HS512"}
_ALLOWED_SAMESITE_VALUES = {"lax", "strict", "none"}
_SUPPORTED_PG_DRIVERS = {"postgres", "postgresql", "postgresql+psycopg"}
_SUPPORTED_REDIS_SCHEMES = {"redis", "rediss"}
_DEV_JWT_SECRET_DEFAULT = "change-me-in-production-use-a-long-random-secret"
_HOSTNAME_RE = re.compile(
    r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$"
)
_MIN_TRUSTED_PROXY_IPV4_PREFIX = 8
_MIN_TRUSTED_PROXY_IPV6_PREFIX = 32
# ::ffff:0.0.0.0/96 maps the entire IPv4 space; require at least an IPv4 /8 equivalent (96 + 8).
_IPV4_MAPPED_V6_NET = ipaddress.IPv6Network("::ffff:0.0.0.0/96")
_MIN_TRUSTED_PROXY_V4_MAPPED_PREFIX = 104

# Upper bounds prevent accidental misconfiguration from disabling throttling or stalling workers.
_MAX_REQUEST_LIMIT = 10_000
_MAX_WINDOW_SECONDS = 86_400  # 24 hours
_MAX_REDIS_TIMEOUT_SECONDS = 30.0
_MAX_RESERVATION_LEASE_SECONDS = 600  # 10 minutes
_MAX_DEMO_SESSION_MINUTES = 1_440  # 24 hours
_MAX_DEMO_WORKSPACES = 1_000
_MAX_DEMO_CLEANUP_BATCH = 100
_MAX_DB_POOL_SIZE = 50
_MAX_DB_POOL_RECYCLE_SECONDS = 3_600
_MAX_DB_POOL_TIMEOUT_SECONDS = 60


def _is_local_or_loopback_host(host: str | None, *, allow_dot_local: bool = True) -> bool:
    """Return True if host is missing, localhost, loopback, unspecified, or local."""
    if host is None:
        return True
    cleaned = host.strip().lower().rstrip(".").strip("[]")
    if not cleaned:
        return True
    if cleaned == "localhost" or cleaned.endswith(".localhost"):
        return True
    if not allow_dot_local and (cleaned == "local" or cleaned.endswith(".local")):
        return True
    try:
        addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return False
    return addr.is_loopback or addr.is_unspecified


class Settings(BaseSettings):
    """Application settings loaded from environment variables or .env."""

    APP_NAME: str = "BizLedger"
    ENV: str = "development"
    DATABASE_URL: str = "postgresql+psycopg://bizledger:bizledger@localhost:5432/bizledger"
    DB_POOL_SIZE: int = 5
    DB_MAX_OVERFLOW: int = 5
    DB_POOL_RECYCLE_SECONDS: int = 300
    DB_POOL_TIMEOUT_SECONDS: int = 10

    JWT_SECRET_KEY: str = _DEV_JWT_SECRET_DEFAULT
    JWT_ALGORITHM: str = "HS256"
    JWT_SESSION_EXPIRE_MINUTES: int = 720  # 12 hours when Remember Me is unchecked
    JWT_EXPIRE_MINUTES: int = 10080  # 7 days when Remember Me is checked

    COOKIE_SECURE: bool = False
    COOKIE_SAMESITE: str = "lax"
    ACCESS_COOKIE_NAME: str = "access_token"
    CSRF_COOKIE_NAME: str = "csrf_token"
    CSRF_HEADER_NAME: str = "X-CSRF-Token"

    CORS_ORIGINS: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]
    ALLOWED_HOSTS: list[str] = ["localhost", "127.0.0.1", "[::1]", "testserver"]
    # Explicit reverse-proxy IPs/CIDRs trusted for X-Forwarded-Proto/For (empty = trust none).
    TRUSTED_PROXIES: list[str] = []

    # Authentication rate-limiting settings (Stage 1 configuration preparation).
    RATE_LIMIT_ENABLED: bool = False
    REDIS_URL: SecretStr | None = None
    RATE_LIMIT_HMAC_SECRET: SecretStr | None = None
    LOGIN_IP_LIMIT: int = 15
    LOGIN_IP_WINDOW_SECONDS: int = 60
    LOGIN_ACCOUNT_IP_FAILURE_LIMIT: int = 5
    LOGIN_ACCOUNT_IP_WINDOW_SECONDS: int = 900
    REGISTER_IP_LIMIT: int = 5
    REGISTER_IP_WINDOW_SECONDS: int = 900
    REDIS_CONNECT_TIMEOUT_SECONDS: float = 1.0
    REDIS_SOCKET_TIMEOUT_SECONDS: float = 1.0
    LOGIN_RESERVATION_LEASE_SECONDS: int = 120

    # Public portfolio demo mode (explicit server-controlled opt-in; disabled by default).
    DEMO_MODE: bool = False
    DEMO_SESSION_EXPIRE_MINUTES: int = 120
    DEMO_MAX_ACTIVE_WORKSPACES: int = 100
    DEMO_CREATE_IP_LIMIT: int = 10
    DEMO_CREATE_IP_WINDOW_SECONDS: int = 3600
    DEMO_CLEANUP_BATCH_SIZE: int = 10

    # Single-origin SPA static file serving (disabled by default; used by Demo deployment).
    SERVE_SPA: bool = False
    SPA_DIST_DIR: str | None = None

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    @property
    def is_production(self) -> bool:
        return self.ENV.strip().lower() == "production"

    @property
    def is_testing(self) -> bool:
        return self.ENV.strip().lower() == "testing"

    @property
    def is_development(self) -> bool:
        return self.ENV.strip().lower() == "development"

    @property
    def effective_cookie_secure(self) -> bool:
        """Always enforce Secure cookies in production."""
        return self.is_production or self.COOKIE_SECURE

    @field_validator(
        "DB_POOL_SIZE",
        "DB_MAX_OVERFLOW",
        "DB_POOL_RECYCLE_SECONDS",
        "DB_POOL_TIMEOUT_SECONDS",
        "LOGIN_IP_LIMIT",
        "LOGIN_IP_WINDOW_SECONDS",
        "LOGIN_ACCOUNT_IP_FAILURE_LIMIT",
        "LOGIN_ACCOUNT_IP_WINDOW_SECONDS",
        "REGISTER_IP_LIMIT",
        "REGISTER_IP_WINDOW_SECONDS",
        "LOGIN_RESERVATION_LEASE_SECONDS",
        "DEMO_SESSION_EXPIRE_MINUTES",
        "DEMO_MAX_ACTIVE_WORKSPACES",
        "DEMO_CREATE_IP_LIMIT",
        "DEMO_CREATE_IP_WINDOW_SECONDS",
        "DEMO_CLEANUP_BATCH_SIZE",
        mode="before",
    )
    @classmethod
    def parse_strict_integer(cls, value: Any) -> int:
        """Accept ints and integer env strings, rejecting booleans and floats."""
        if isinstance(value, bool) or isinstance(value, float):
            raise ValueError("Setting must be a whole integer, not a boolean or float")
        if isinstance(value, int):
            return value
        if isinstance(value, str):
            cleaned = value.strip()
            if not cleaned or any(ch in cleaned for ch in (".", "e", "E")):
                raise ValueError("Setting must be a whole integer")
            try:
                return int(cleaned)
            except ValueError:
                raise ValueError("Setting must be a whole integer") from None
        raise ValueError("Setting must be a whole integer")

    @field_validator(
        "REDIS_CONNECT_TIMEOUT_SECONDS",
        "REDIS_SOCKET_TIMEOUT_SECONDS",
        mode="before",
    )
    @classmethod
    def parse_finite_timeout(cls, value: Any) -> float:
        """Accept positive finite numbers for Redis timeouts, rejecting bool/NaN/Inf."""
        if isinstance(value, bool):
            raise ValueError("Timeout must be a positive finite number, not a boolean")
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            raise ValueError("Timeout must be a positive finite number") from None
        if not math.isfinite(parsed):
            raise ValueError("Timeout must be a finite number")
        return parsed

    @model_validator(mode="after")
    def validate_security_settings(self) -> "Settings":
        provided_fields = set(self.model_fields_set)

        env_normalized = self.ENV.strip().lower()
        if env_normalized not in _ALLOWED_ENVS:
            raise ValueError(f"ENV must be one of {sorted(_ALLOWED_ENVS)}")
        self.ENV = env_normalized

        if self.JWT_ALGORITHM not in _ALLOWED_JWT_ALGORITHMS:
            raise ValueError(
                f"JWT_ALGORITHM must be one of {sorted(_ALLOWED_JWT_ALGORITHMS)}"
            )

        samesite = self.COOKIE_SAMESITE.strip().lower()
        if samesite not in _ALLOWED_SAMESITE_VALUES:
            raise ValueError("COOKIE_SAMESITE must be 'lax', 'strict', or 'none'")
        self.COOKIE_SAMESITE = samesite

        if samesite == "none" and not self.effective_cookie_secure:
            raise ValueError("COOKIE_SAMESITE='none' requires Secure cookies")

        if self.is_production and (
            "JWT_SECRET_KEY" not in provided_fields
            or self.JWT_SECRET_KEY != self.JWT_SECRET_KEY.strip()
            or self.JWT_SECRET_KEY == _DEV_JWT_SECRET_DEFAULT
            or len(self.JWT_SECRET_KEY) < 32
        ):
            raise ValueError(
                "JWT_SECRET_KEY must be explicitly set to a non-whitespace >=32-char secret in production"
            )

        self._validate_and_normalize_database_url(provided_fields)
        self._validate_and_normalize_cors_origins(provided_fields)
        self._validate_and_normalize_allowed_hosts(provided_fields)
        self._validate_and_normalize_trusted_proxies()
        self._validate_rate_limit_settings(provided_fields)
        self._validate_db_pool_settings()
        self._validate_demo_and_spa_settings()
        return self

    def _validate_and_normalize_database_url(self, provided_fields: set[str]) -> None:
        if self.is_production and "DATABASE_URL" not in provided_fields:
            raise ValueError("DATABASE_URL must be explicitly configured in production")

        raw_url = (self.DATABASE_URL or "").strip()
        if not raw_url:
            raise ValueError("DATABASE_URL must not be empty")

        try:
            parsed = make_url(raw_url)
        except ArgumentError:
            raise ValueError("DATABASE_URL is not a valid PostgreSQL SQLAlchemy URL") from None

        if parsed.drivername not in _SUPPORTED_PG_DRIVERS:
            raise ValueError(
                "DATABASE_URL must use a supported PostgreSQL scheme "
                "('postgresql+psycopg://', 'postgresql://', or 'postgres://')"
            )

        raw_db_name = parsed.database or ""
        if not raw_db_name or not raw_db_name.strip() or "/" in raw_db_name:
            raise ValueError("DATABASE_URL must specify a valid PostgreSQL database name")

        if parsed.port is not None and not (1 <= parsed.port <= 65535):
            raise ValueError("DATABASE_URL port must be between 1 and 65535")

        if self.is_production:
            socket_host = parsed.query.get("host")
            if isinstance(socket_host, str) and socket_host:
                if socket_host.startswith("/") or _is_local_or_loopback_host(
                    socket_host, allow_dot_local=False
                ):
                    raise ValueError(
                        "DATABASE_URL cannot use a local socket, localhost, or loopback host in production"
                    )
            if (
                not (isinstance(socket_host, str) and socket_host)
                and _is_local_or_loopback_host(parsed.host, allow_dot_local=False)
            ) or (
                parsed.host is not None
                and _is_local_or_loopback_host(parsed.host, allow_dot_local=False)
            ):
                raise ValueError(
                    "DATABASE_URL cannot use a missing, localhost, or loopback host in production"
                )

        if parsed.drivername != "postgresql+psycopg":
            parsed = parsed.set(drivername="postgresql+psycopg")

        self.DATABASE_URL = parsed.render_as_string(hide_password=False)

    def _validate_and_normalize_cors_origins(self, provided_fields: set[str]) -> None:
        if self.is_production and "CORS_ORIGINS" not in provided_fields:
            raise ValueError("CORS_ORIGINS must be explicitly configured in production")

        if not self.CORS_ORIGINS:
            raise ValueError("CORS_ORIGINS must contain at least one explicit origin")

        normalized_origins: list[str] = []
        for raw_origin in self.CORS_ORIGINS:
            stripped = raw_origin.strip()
            if not stripped or stripped == "*":
                raise ValueError(
                    "CORS_ORIGINS must contain explicit origins and must not include '*'"
                )
            if "?" in stripped or "#" in stripped:
                raise ValueError(
                    "CORS_ORIGINS entries must only include scheme, host, and optional port"
                )

            cleaned = stripped.rstrip("/")
            parts = urlsplit(cleaned)
            scheme = parts.scheme.lower()
            if scheme not in {"http", "https"} or not parts.netloc or not parts.hostname:
                raise ValueError("CORS_ORIGINS entries must be valid http:// or https:// origins")
            if parts.path not in {"", "/"} or parts.query or parts.fragment:
                raise ValueError(
                    "CORS_ORIGINS entries must only include scheme, host, and optional port"
                )
            if parts.username is not None or parts.password is not None:
                raise ValueError("CORS_ORIGINS entries must not include credentials")
            if parts.netloc.endswith(":"):
                raise ValueError("CORS_ORIGINS entries must not include an empty port")

            try:
                port = parts.port
            except ValueError:
                raise ValueError("CORS_ORIGINS entries must use a valid numeric port") from None
            if port is not None and not (1 <= port <= 65535):
                raise ValueError("CORS_ORIGINS port must be between 1 and 65535")

            if self.is_production:
                if scheme != "https":
                    raise ValueError("Production CORS_ORIGINS entries must use https://")
                if _is_local_or_loopback_host(parts.hostname, allow_dot_local=False):
                    raise ValueError(
                        "Production CORS_ORIGINS cannot include localhost or loopback origins"
                    )

            hostname = parts.hostname.lower()
            host_formatted = f"[{hostname}]" if ":" in hostname else hostname
            default_port = 443 if scheme == "https" else 80
            port_suffix = f":{port}" if port is not None and port != default_port else ""
            normalized = f"{scheme}://{host_formatted}{port_suffix}"
            if normalized not in normalized_origins:
                normalized_origins.append(normalized)

        self.CORS_ORIGINS = normalized_origins

    def _validate_and_normalize_allowed_hosts(self, provided_fields: set[str]) -> None:
        if self.is_production and "ALLOWED_HOSTS" not in provided_fields:
            raise ValueError("ALLOWED_HOSTS must be explicitly configured in production")

        if not self.ALLOWED_HOSTS:
            raise ValueError("ALLOWED_HOSTS must contain at least one valid host")

        normalized_hosts: list[str] = []
        for raw_host in self.ALLOWED_HOSTS:
            cleaned = raw_host.strip().lower()
            if not cleaned:
                raise ValueError("ALLOWED_HOSTS must not contain empty entries")
            if "*" in cleaned:
                raise ValueError("ALLOWED_HOSTS must not contain wildcard patterns")
            if any(token in cleaned for token in ("://", "/", "?", "#", "@")):
                raise ValueError(
                    "ALLOWED_HOSTS entries must be hostnames or IP literals without schemes, paths, or credentials"
                )

            parsed = parse_host_header(cleaned)
            if parsed is None or parsed.port is not None or parsed.host.lower() != cleaned:
                raise ValueError(
                    "ALLOWED_HOSTS entries must be valid hostnames or bracketed IPv6 literals without ports"
                )

            if cleaned.startswith("[") and cleaned.endswith("]"):
                try:
                    ipv6_addr = ipaddress.IPv6Address(cleaned[1:-1])
                except ValueError:
                    raise ValueError("ALLOWED_HOSTS contains an invalid IPv6 literal") from None
                cleaned = f"[{ipv6_addr.compressed}]"
            else:
                try:
                    ipaddress.IPv4Address(cleaned)
                except ValueError:
                    if len(cleaned) > 253 or not _HOSTNAME_RE.match(cleaned):
                        raise ValueError("ALLOWED_HOSTS contains an invalid hostname") from None

            if self.is_production and (
                cleaned == "testserver"
                or _is_local_or_loopback_host(cleaned, allow_dot_local=False)
            ):
                raise ValueError(
                    "Production ALLOWED_HOSTS cannot include localhost, loopback, or testserver hosts"
                )

            if cleaned not in normalized_hosts:
                normalized_hosts.append(cleaned)

        self.ALLOWED_HOSTS = normalized_hosts

    def _validate_and_normalize_trusted_proxies(self) -> None:
        normalized_proxies: list[str] = []
        for raw_proxy in self.TRUSTED_PROXIES:
            cleaned = raw_proxy.strip()
            if not cleaned or cleaned == "*":
                raise ValueError(
                    "TRUSTED_PROXIES must contain explicit IP addresses or CIDR ranges and must not include '*'"
                )
            if "/" in cleaned:
                try:
                    net = ipaddress.ip_network(cleaned, strict=False)
                except ValueError:
                    raise ValueError(
                        "TRUSTED_PROXIES entries must be valid IP addresses or CIDR ranges"
                    ) from None

                if isinstance(net, ipaddress.IPv4Network):
                    if net.prefixlen < _MIN_TRUSTED_PROXY_IPV4_PREFIX:
                        raise ValueError(
                            f"TRUSTED_PROXIES IPv4 networks must use prefix length >= /{_MIN_TRUSTED_PROXY_IPV4_PREFIX}"
                        )
                else:
                    if net.prefixlen < _MIN_TRUSTED_PROXY_IPV6_PREFIX:
                        raise ValueError(
                            f"TRUSTED_PROXIES IPv6 networks must use prefix length >= /{_MIN_TRUSTED_PROXY_IPV6_PREFIX}"
                        )
                    if (
                        net.overlaps(_IPV4_MAPPED_V6_NET)
                        and net.prefixlen < _MIN_TRUSTED_PROXY_V4_MAPPED_PREFIX
                    ):
                        raise ValueError(
                            "TRUSTED_PROXIES IPv4-mapped IPv6 networks must use prefix length >= "
                            f"/{_MIN_TRUSTED_PROXY_V4_MAPPED_PREFIX}"
                        )
                canonical = str(net)
            else:
                try:
                    addr = ipaddress.ip_address(cleaned)
                except ValueError:
                    raise ValueError(
                        "TRUSTED_PROXIES entries must be valid IP addresses or CIDR ranges"
                    ) from None
                canonical = str(addr)

            if canonical not in normalized_proxies:
                normalized_proxies.append(canonical)

        self.TRUSTED_PROXIES = normalized_proxies

    def _validate_rate_limit_settings(self, provided_fields: set[str]) -> None:
        self._validate_rate_limit_numeric_bounds()
        self._validate_rate_limit_hmac_secret(provided_fields)
        self._validate_redis_url(provided_fields)

        if self.is_production and (
            "RATE_LIMIT_ENABLED" not in provided_fields or not self.RATE_LIMIT_ENABLED
        ):
            raise ValueError(
                "RATE_LIMIT_ENABLED must be explicitly set to True in production"
            )

    def _validate_rate_limit_numeric_bounds(self) -> None:
        for field_name in (
            "LOGIN_IP_LIMIT",
            "LOGIN_ACCOUNT_IP_FAILURE_LIMIT",
            "REGISTER_IP_LIMIT",
            "DEMO_CREATE_IP_LIMIT",
        ):
            val = getattr(self, field_name)
            if not (1 <= val <= _MAX_REQUEST_LIMIT):
                raise ValueError(
                    f"{field_name} must be between 1 and {_MAX_REQUEST_LIMIT}"
                )

        for field_name in (
            "LOGIN_IP_WINDOW_SECONDS",
            "LOGIN_ACCOUNT_IP_WINDOW_SECONDS",
            "REGISTER_IP_WINDOW_SECONDS",
            "DEMO_CREATE_IP_WINDOW_SECONDS",
        ):
            val = getattr(self, field_name)
            if not (1 <= val <= _MAX_WINDOW_SECONDS):
                raise ValueError(
                    f"{field_name} must be between 1 and {_MAX_WINDOW_SECONDS}"
                )

        if not (1 <= self.LOGIN_RESERVATION_LEASE_SECONDS <= _MAX_RESERVATION_LEASE_SECONDS):
            raise ValueError(
                "LOGIN_RESERVATION_LEASE_SECONDS must be between 1 and "
                f"{_MAX_RESERVATION_LEASE_SECONDS}"
            )

        for field_name in (
            "REDIS_CONNECT_TIMEOUT_SECONDS",
            "REDIS_SOCKET_TIMEOUT_SECONDS",
        ):
            val = getattr(self, field_name)
            if not (0.0 < val <= _MAX_REDIS_TIMEOUT_SECONDS):
                raise ValueError(
                    f"{field_name} must be greater than 0 and <= {_MAX_REDIS_TIMEOUT_SECONDS}"
                )

    def _validate_rate_limit_hmac_secret(self, provided_fields: set[str]) -> None:
        if self.is_production and (
            "RATE_LIMIT_HMAC_SECRET" not in provided_fields
            or self.RATE_LIMIT_HMAC_SECRET is None
        ):
            raise ValueError(
                "RATE_LIMIT_HMAC_SECRET must be explicitly configured in production"
            )

        if self.RATE_LIMIT_HMAC_SECRET is None:
            return

        raw_secret = self.RATE_LIMIT_HMAC_SECRET.get_secret_value()
        if not raw_secret or not raw_secret.strip() or raw_secret != raw_secret.strip():
            raise ValueError(
                "RATE_LIMIT_HMAC_SECRET must not be empty, whitespace-only, or whitespace-padded"
            )

        if self.is_production:
            if len(raw_secret) < 32 or len(raw_secret.encode("utf-8")) < 32:
                raise ValueError(
                    "RATE_LIMIT_HMAC_SECRET must be at least 32 characters in production"
                )
            if raw_secret == self.JWT_SECRET_KEY:
                raise ValueError(
                    "RATE_LIMIT_HMAC_SECRET must be distinct from JWT_SECRET_KEY in production"
                )

    def _validate_redis_url(self, provided_fields: set[str]) -> None:
        if self.is_production and (
            "REDIS_URL" not in provided_fields or self.REDIS_URL is None
        ):
            raise ValueError("REDIS_URL must be explicitly configured in production")

        if self.REDIS_URL is None:
            return

        raw_url = self.REDIS_URL.get_secret_value().strip()
        if not raw_url:
            raise ValueError("REDIS_URL must not be empty when provided")

        parts = urlsplit(raw_url)
        scheme = parts.scheme.lower()
        if scheme not in _SUPPORTED_REDIS_SCHEMES:
            raise ValueError("REDIS_URL must use the 'redis://' or 'rediss://' scheme")
        if not parts.netloc or not parts.hostname:
            raise ValueError("REDIS_URL must include a valid hostname")
        if parts.netloc.endswith(":"):
            raise ValueError("REDIS_URL must not include an empty port")

        try:
            port = parts.port
        except ValueError:
            raise ValueError("REDIS_URL must use a valid numeric port") from None
        if port is not None and not (1 <= port <= 65535):
            raise ValueError("REDIS_URL port must be between 1 and 65535")

        if parts.path not in {"", "/"}:
            if "/" in parts.path[1:] or not parts.path[1:].isdigit():
                raise ValueError(
                    "REDIS_URL database path must be a non-negative integer index"
                )

        if self.is_production:
            if scheme != "rediss":
                raise ValueError("Production REDIS_URL must use TLS ('rediss://')")
            if _is_local_or_loopback_host(parts.hostname, allow_dot_local=False):
                raise ValueError(
                    "Production REDIS_URL cannot use a missing, localhost, or loopback host"
                )
            query_params = {
                key.lower(): [val.strip().lower() for val in values]
                for key, values in parse_qs(parts.query, keep_blank_values=True).items()
            }
            if "ssl_cert_reqs" in query_params and any(
                val != "required" for val in query_params["ssl_cert_reqs"]
            ):
                raise ValueError(
                    "Production REDIS_URL cannot weaken TLS certificate verification"
                )
            if "ssl_check_hostname" in query_params and any(
                val not in {"true", "1", "yes", "on"}
                for val in query_params["ssl_check_hostname"]
            ):
                raise ValueError(
                    "Production REDIS_URL cannot disable TLS hostname verification"
                )

        self.REDIS_URL = SecretStr(raw_url)

    def _validate_db_pool_settings(self) -> None:
        if not (1 <= self.DB_POOL_SIZE <= _MAX_DB_POOL_SIZE):
            raise ValueError(f"DB_POOL_SIZE must be between 1 and {_MAX_DB_POOL_SIZE}")
        if not (0 <= self.DB_MAX_OVERFLOW <= _MAX_DB_POOL_SIZE):
            raise ValueError(f"DB_MAX_OVERFLOW must be between 0 and {_MAX_DB_POOL_SIZE}")
        if not (30 <= self.DB_POOL_RECYCLE_SECONDS <= _MAX_DB_POOL_RECYCLE_SECONDS):
            raise ValueError(
                f"DB_POOL_RECYCLE_SECONDS must be between 30 and {_MAX_DB_POOL_RECYCLE_SECONDS}"
            )
        if not (1 <= self.DB_POOL_TIMEOUT_SECONDS <= _MAX_DB_POOL_TIMEOUT_SECONDS):
            raise ValueError(
                f"DB_POOL_TIMEOUT_SECONDS must be between 1 and {_MAX_DB_POOL_TIMEOUT_SECONDS}"
            )

    def _validate_demo_and_spa_settings(self) -> None:
        if not (5 <= self.DEMO_SESSION_EXPIRE_MINUTES <= _MAX_DEMO_SESSION_MINUTES):
            raise ValueError(
                f"DEMO_SESSION_EXPIRE_MINUTES must be between 5 and {_MAX_DEMO_SESSION_MINUTES}"
            )
        if not (1 <= self.DEMO_MAX_ACTIVE_WORKSPACES <= _MAX_DEMO_WORKSPACES):
            raise ValueError(
                f"DEMO_MAX_ACTIVE_WORKSPACES must be between 1 and {_MAX_DEMO_WORKSPACES}"
            )
        if not (1 <= self.DEMO_CLEANUP_BATCH_SIZE <= _MAX_DEMO_CLEANUP_BATCH):
            raise ValueError(
                f"DEMO_CLEANUP_BATCH_SIZE must be between 1 and {_MAX_DEMO_CLEANUP_BATCH}"
            )

        if self.SPA_DIST_DIR is not None:
            cleaned_dir = self.SPA_DIST_DIR.strip()
            self.SPA_DIST_DIR = cleaned_dir or None

        if self.SERVE_SPA and self.SPA_DIST_DIR is None:
            raise ValueError("SPA_DIST_DIR must be configured when SERVE_SPA is enabled")

        if self.is_production and self.DEMO_MODE and self.DEMO_SESSION_EXPIRE_MINUTES > 720:
            raise ValueError(
                "DEMO_SESSION_EXPIRE_MINUTES cannot exceed 720 minutes in production"
            )


@lru_cache
def get_settings() -> Settings:
    return Settings()

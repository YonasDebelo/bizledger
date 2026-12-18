from functools import lru_cache
import ipaddress
import re
from urllib.parse import urlsplit

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from starlette._utils import parse_host_header

_ALLOWED_ENVS = {"development", "testing", "production"}
_ALLOWED_JWT_ALGORITHMS = {"HS256", "HS384", "HS512"}
_ALLOWED_SAMESITE_VALUES = {"lax", "strict", "none"}
_SUPPORTED_PG_DRIVERS = {"postgres", "postgresql", "postgresql+psycopg"}
_DEV_JWT_SECRET_DEFAULT = "change-me-in-production-use-a-long-random-secret"
_HOSTNAME_RE = re.compile(
    r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$"
)
_MIN_TRUSTED_PROXY_IPV4_PREFIX = 8
_MIN_TRUSTED_PROXY_IPV6_PREFIX = 32
# ::ffff:0.0.0.0/96 maps the entire IPv4 space; require at least an IPv4 /8 equivalent (96 + 8).
_IPV4_MAPPED_V6_NET = ipaddress.IPv6Network("::ffff:0.0.0.0/96")
_MIN_TRUSTED_PROXY_V4_MAPPED_PREFIX = 104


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


@lru_cache
def get_settings() -> Settings:
    return Settings()

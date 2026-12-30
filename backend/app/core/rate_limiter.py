"""Independent Redis-backed authentication rate-limiter service.

This module implements atomic sliding-window rate limits and leased login
attempt reservations using Redis Lua scripts and Redis server ``TIME``.
Identifiers are derived with domain-separated HMAC-SHA256 digests so raw email
addresses and raw IP addresses never appear in Redis keys or logs.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import ipaddress
import secrets
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.core.config import Settings

KEY_PREFIX = "rl:v1"

DOMAIN_LOGIN_IP = "bizledger:rl:v1:login_ip"
DOMAIN_REGISTER_IP = "bizledger:rl:v1:register_ip"
DOMAIN_DEMO_CREATE_IP = "bizledger:rl:v1:demo_create_ip"
DOMAIN_LOGIN_ACCOUNT_IP = "bizledger:rl:v1:login_account_ip"
DOMAIN_RESERVATION_OWNER = "bizledger:rl:v1:reservation_owner"

# Atomically expire entries outside the sliding window, enforce the limit,
# record a unique attempt member using Redis server TIME, and refresh the TTL.
SLIDING_WINDOW_CHECK_AND_RECORD_SCRIPT = """
if redis.replicate_commands then
    redis.replicate_commands()
end
local time_res = redis.call("TIME")
local now_ms = tonumber(time_res[1]) * 1000 + math.floor(tonumber(time_res[2]) / 1000)
local window_ms = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local member_id = ARGV[3]

local cutoff = now_ms - window_ms
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", cutoff)

local count = redis.call("ZCARD", KEYS[1])
if count >= limit then
    local oldest = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
    local retry_after_ms = window_ms
    if oldest[2] then
        retry_after_ms = tonumber(oldest[2]) + window_ms - now_ms
    end
    if retry_after_ms < 1000 then
        retry_after_ms = 1000
    end
    local retry_after_sec = math.ceil(retry_after_ms / 1000)
    return {0, count, retry_after_sec}
end

redis.call("ZADD", KEYS[1], now_ms, member_id)
redis.call("PEXPIRE", KEYS[1], window_ms)
return {1, count + 1, 0}
"""

# Atomically prune expired failures and expired reservations, verify capacity
# against failed_attempts + active_reservations, and create a leased reservation.
# KEYS: [fail_zset, resv_idx_zset, resv_hash]
# ARGV: [window_ms, limit, lease_ms, reservation_id, owner_digest]
RESERVE_LOGIN_ATTEMPT_SCRIPT = """
if redis.replicate_commands then
    redis.replicate_commands()
end
local time_res = redis.call("TIME")
local now_ms = tonumber(time_res[1]) * 1000 + math.floor(tonumber(time_res[2]) / 1000)
local window_ms = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local lease_ms = tonumber(ARGV[3])
local reservation_id = ARGV[4]
local owner = ARGV[5]

local fail_cutoff = now_ms - window_ms
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", fail_cutoff)
redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", now_ms)

local fail_count = redis.call("ZCARD", KEYS[1])
local active_resv_count = redis.call("ZCARD", KEYS[2])
local total = fail_count + active_resv_count

if total >= limit then
    local oldest_fail = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
    local oldest_resv = redis.call("ZRANGE", KEYS[2], 0, 0, "WITHSCORES")
    local retry_after_ms = nil
    if oldest_fail[2] then
        retry_after_ms = tonumber(oldest_fail[2]) + window_ms - now_ms
    end
    if oldest_resv[2] then
        local resv_wait = tonumber(oldest_resv[2]) - now_ms
        if retry_after_ms == nil or resv_wait < retry_after_ms then
            retry_after_ms = resv_wait
        end
    end
    if retry_after_ms == nil or retry_after_ms < 1000 then
        retry_after_ms = 1000
    end
    local retry_after_sec = math.ceil(retry_after_ms / 1000)
    return {0, total, retry_after_sec}
end

local expires_at_ms = now_ms + lease_ms
redis.call("ZADD", KEYS[2], expires_at_ms, reservation_id)
local existing_pttl = redis.call("PTTL", KEYS[2])
if existing_pttl < lease_ms then
    redis.call("PEXPIRE", KEYS[2], lease_ms)
end
redis.call("HSET", KEYS[3], "owner", owner, "expires_at_ms", tostring(expires_at_ms))
redis.call("PEXPIRE", KEYS[3], lease_ms)
return {1, total + 1, expires_at_ms}
"""

# Atomically validate reservation existence, owner, and lease expiration, then
# consume the reservation and optionally record a failed attempt.
# KEYS: [fail_zset, resv_idx_zset, resv_hash]
# ARGV: [reservation_id, expected_owner, is_failure, window_ms, failure_member_id]
# Status codes:
#   1: finalized
#  -1: missing or already finalized
#  -2: ownership mismatch (reservation preserved)
#  -3: reservation expired (stale reservation cleaned up)
FINALIZE_LOGIN_RESERVATION_SCRIPT = """
if redis.replicate_commands then
    redis.replicate_commands()
end
local time_res = redis.call("TIME")
local now_ms = tonumber(time_res[1]) * 1000 + math.floor(tonumber(time_res[2]) / 1000)
local reservation_id = ARGV[1]
local expected_owner = ARGV[2]
local is_failure = ARGV[3]
local window_ms = tonumber(ARGV[4])
local failure_member_id = ARGV[5]

local stored_owner = redis.call("HGET", KEYS[3], "owner")
local stored_exp = redis.call("HGET", KEYS[3], "expires_at_ms")
if not stored_owner or not stored_exp then
    redis.call("ZREM", KEYS[2], reservation_id)
    return {-1, 0}
end

if stored_owner ~= expected_owner then
    return {-2, 0}
end

if tonumber(stored_exp) <= now_ms then
    redis.call("DEL", KEYS[3])
    redis.call("ZREM", KEYS[2], reservation_id)
    return {-3, 0}
end

redis.call("DEL", KEYS[3])
redis.call("ZREM", KEYS[2], reservation_id)

if is_failure == "1" then
    local fail_cutoff = now_ms - window_ms
    redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", fail_cutoff)
    redis.call("ZADD", KEYS[1], now_ms, failure_member_id)
    redis.call("PEXPIRE", KEYS[1], window_ms)
    return {1, redis.call("ZCARD", KEYS[1])}
end

return {1, redis.call("ZCARD", KEYS[1])}
"""


class RateLimitError(Exception):
    """Base exception for authentication rate-limiter failures."""


class RateLimitConfigError(RateLimitError):
    """Raised when required rate-limiter configuration is missing or invalid."""


class RedisUnavailableError(RateLimitError):
    """Raised when Redis cannot be reached or returns an operational error."""


class RateLimitExceededError(RateLimitError):
    """Raised when a rate-limit threshold has been exceeded."""

    def __init__(
        self,
        *,
        scope: str,
        retry_after_seconds: int,
        current_count: int = 0,
        limit: int = 0,
        message: str = "Rate limit exceeded.",
    ) -> None:
        self.scope = scope
        self.retry_after_seconds = retry_after_seconds
        self.current_count = current_count
        self.limit = limit
        super().__init__(message)


class InvalidReservationError(RateLimitError):
    """Raised when a reservation is missing, finalized, mismatched, or expired."""

    def __init__(self, message: str, *, reason: str) -> None:
        self.reason = reason
        super().__init__(message)


@dataclass(frozen=True, slots=True)
class RateLimitResult:
    """Result returned when a sliding-window check allows a request."""

    scope: str
    current_count: int
    limit: int
    window_seconds: int


@dataclass(frozen=True, slots=True)
class LoginReservation:
    """Represents an active leased login reservation bound to an account/IP pair."""

    reservation_id: str
    account_ip_digest: str
    owner_digest: str
    expires_at_ms: int
    current_count: int
    limit: int


@dataclass(frozen=True, slots=True)
class RateLimitPolicy:
    """Resolved positive numeric thresholds and Redis timeouts for rate limiting."""

    login_ip_limit: int
    login_ip_window_seconds: int
    login_account_ip_failure_limit: int
    login_account_ip_window_seconds: int
    register_ip_limit: int
    register_ip_window_seconds: int
    login_reservation_lease_seconds: int
    demo_create_ip_limit: int = 10
    demo_create_ip_window_seconds: int = 3600

    @classmethod
    def from_settings(cls, settings: Settings) -> RateLimitPolicy:
        """Build a policy instance from validated application settings."""
        return cls(
            login_ip_limit=settings.LOGIN_IP_LIMIT,
            login_ip_window_seconds=settings.LOGIN_IP_WINDOW_SECONDS,
            login_account_ip_failure_limit=settings.LOGIN_ACCOUNT_IP_FAILURE_LIMIT,
            login_account_ip_window_seconds=settings.LOGIN_ACCOUNT_IP_WINDOW_SECONDS,
            register_ip_limit=settings.REGISTER_IP_LIMIT,
            register_ip_window_seconds=settings.REGISTER_IP_WINDOW_SECONDS,
            login_reservation_lease_seconds=settings.LOGIN_RESERVATION_LEASE_SECONDS,
            demo_create_ip_limit=settings.DEMO_CREATE_IP_LIMIT,
            demo_create_ip_window_seconds=settings.DEMO_CREATE_IP_WINDOW_SECONDS,
        )


def normalize_email(email: str) -> str:
    """Normalize an email address consistently with authentication schemas."""
    if not isinstance(email, str):
        raise ValueError("Email must be a string.")
    normalized = email.strip().lower()
    if not normalized:
        raise ValueError("Email must not be empty.")
    return normalized


def normalize_ip(ip_address: str) -> str:
    """Normalize an IPv4 or IPv6 address using canonical ipaddress formatting."""
    if not isinstance(ip_address, str):
        raise ValueError("IP address must be a string.")
    candidate = ip_address.strip()
    if candidate.startswith("[") and candidate.endswith("]"):
        candidate = candidate[1:-1].strip()
    if not candidate:
        raise ValueError("IP address must not be empty.")
    try:
        parsed = ipaddress.ip_address(candidate)
    except ValueError:
        raise ValueError("Invalid IP address.") from None
    if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped is not None:
        return str(parsed.ipv4_mapped)
    return parsed.compressed


def _encode_hmac_payload(domain: str, *parts: str) -> bytes:
    """Encode domain and parts with explicit 4-byte length prefixes."""
    chunks: list[bytes] = []
    for part in (domain, *parts):
        raw = part.encode("utf-8")
        chunks.append(len(raw).to_bytes(4, "big"))
        chunks.append(raw)
    return b"".join(chunks)


def derive_hmac_identifier(secret: bytes, domain: str, *parts: str) -> str:
    """Derive a domain-separated HMAC-SHA256 hex digest with unambiguous framing."""
    if not secret:
        raise RateLimitConfigError("Rate limit HMAC secret must not be empty.")
    payload = _encode_hmac_payload(domain, *parts)
    return hmac.new(secret, payload, hashlib.sha256).hexdigest()


def build_login_ip_key(ip_digest: str) -> str:
    """Return the Redis ZSET key for login IP sliding-window tracking."""
    return f"{KEY_PREFIX}:login:ip:{{{ip_digest}}}"


def build_register_ip_key(ip_digest: str) -> str:
    """Return the Redis ZSET key for registration IP sliding-window tracking."""
    return f"{KEY_PREFIX}:register:ip:{{{ip_digest}}}"


def build_demo_create_ip_key(ip_digest: str) -> str:
    """Return the Redis ZSET key for demo workspace creation IP sliding-window tracking."""
    return f"{KEY_PREFIX}:demo_create:ip:{{{ip_digest}}}"


def build_login_failure_key(account_ip_digest: str) -> str:
    """Return the Redis ZSET key for failed login attempts on an account/IP pair."""
    return f"{KEY_PREFIX}:login:fail:{{{account_ip_digest}}}"


def build_login_reservation_index_key(account_ip_digest: str) -> str:
    """Return the Redis ZSET key indexing active reservations for an account/IP pair."""
    return f"{KEY_PREFIX}:login:resv_idx:{{{account_ip_digest}}}"


def build_login_reservation_hash_key(account_ip_digest: str, reservation_id: str) -> str:
    """Return the Redis Hash key storing reservation ownership and expiry metadata."""
    return f"{KEY_PREFIX}:login:resv:{{{account_ip_digest}}}:{reservation_id}"


def create_redis_client(settings: Settings) -> Redis:
    """Create a configured async Redis client without connecting eagerly."""
    if settings.REDIS_URL is None:
        raise RateLimitConfigError("REDIS_URL must be configured to create a Redis client.")
    redis_url = settings.REDIS_URL.get_secret_value()
    try:
        return Redis.from_url(
            redis_url,
            socket_connect_timeout=settings.REDIS_CONNECT_TIMEOUT_SECONDS,
            socket_timeout=settings.REDIS_SOCKET_TIMEOUT_SECONDS,
            decode_responses=False,
        )
    except Exception:
        # Never re-raise raw URL parsing exceptions that might embed credentials.
        raise RateLimitConfigError("Invalid Redis client configuration.") from None


class RedisRateLimiter:
    """Atomic Redis authentication rate-limiter service."""

    def __init__(
        self,
        *,
        redis_client: Redis,
        hmac_secret: bytes,
        policy: RateLimitPolicy,
    ) -> None:
        if not hmac_secret:
            raise RateLimitConfigError("RATE_LIMIT_HMAC_SECRET must not be empty.")
        self._redis = redis_client
        self._hmac_secret = hmac_secret
        self._policy = policy
        self._sliding_window_script: Any = self._redis.register_script(
            SLIDING_WINDOW_CHECK_AND_RECORD_SCRIPT
        )
        self._reserve_login_script: Any = self._redis.register_script(
            RESERVE_LOGIN_ATTEMPT_SCRIPT
        )
        self._finalize_login_script: Any = self._redis.register_script(
            FINALIZE_LOGIN_RESERVATION_SCRIPT
        )

    @classmethod
    def from_settings(
        cls,
        settings: Settings,
        *,
        redis_client: Redis | None = None,
    ) -> RedisRateLimiter:
        """Construct a RedisRateLimiter from validated application settings."""
        if settings.RATE_LIMIT_HMAC_SECRET is None:
            raise RateLimitConfigError("RATE_LIMIT_HMAC_SECRET must be configured.")
        secret_str = settings.RATE_LIMIT_HMAC_SECRET.get_secret_value()
        if not secret_str or not secret_str.strip():
            raise RateLimitConfigError("RATE_LIMIT_HMAC_SECRET must not be blank.")
        client = redis_client if redis_client is not None else create_redis_client(settings)
        return cls(
            redis_client=client,
            hmac_secret=secret_str.encode("utf-8"),
            policy=RateLimitPolicy.from_settings(settings),
        )

    @property
    def policy(self) -> RateLimitPolicy:
        """Return the active rate-limit policy thresholds."""
        return self._policy

    def login_ip_key(self, ip_address: str) -> str:
        """Derive the pseudonymized Redis key for login IP limiting."""
        norm_ip = normalize_ip(ip_address)
        digest = derive_hmac_identifier(self._hmac_secret, DOMAIN_LOGIN_IP, norm_ip)
        return build_login_ip_key(digest)

    def register_ip_key(self, ip_address: str) -> str:
        """Derive the pseudonymized Redis key for registration IP limiting."""
        norm_ip = normalize_ip(ip_address)
        digest = derive_hmac_identifier(self._hmac_secret, DOMAIN_REGISTER_IP, norm_ip)
        return build_register_ip_key(digest)

    def demo_create_ip_key(self, ip_address: str) -> str:
        """Derive the pseudonymized Redis key for demo workspace creation IP limiting."""
        norm_ip = normalize_ip(ip_address)
        digest = derive_hmac_identifier(self._hmac_secret, DOMAIN_DEMO_CREATE_IP, norm_ip)
        return build_demo_create_ip_key(digest)

    def _derive_account_ip_digests(self, email: str, ip_address: str) -> tuple[str, str]:
        norm_email = normalize_email(email)
        norm_ip = normalize_ip(ip_address)
        account_ip_digest = derive_hmac_identifier(
            self._hmac_secret,
            DOMAIN_LOGIN_ACCOUNT_IP,
            norm_email,
            norm_ip,
        )
        owner_digest = derive_hmac_identifier(
            self._hmac_secret,
            DOMAIN_RESERVATION_OWNER,
            norm_email,
            norm_ip,
        )
        return account_ip_digest, owner_digest

    async def check_login_ip(self, ip_address: str) -> RateLimitResult:
        """Enforce the sliding-window login IP request limit."""
        key = self.login_ip_key(ip_address)
        return await self._check_sliding_window(
            key=key,
            scope="login_ip",
            limit=self._policy.login_ip_limit,
            window_seconds=self._policy.login_ip_window_seconds,
        )

    async def check_register_ip(self, ip_address: str) -> RateLimitResult:
        """Enforce the sliding-window registration IP request limit."""
        key = self.register_ip_key(ip_address)
        return await self._check_sliding_window(
            key=key,
            scope="register_ip",
            limit=self._policy.register_ip_limit,
            window_seconds=self._policy.register_ip_window_seconds,
        )

    async def check_demo_create_ip(self, ip_address: str) -> RateLimitResult:
        """Enforce the sliding-window demo workspace creation IP request limit."""
        key = self.demo_create_ip_key(ip_address)
        return await self._check_sliding_window(
            key=key,
            scope="demo_create_ip",
            limit=self._policy.demo_create_ip_limit,
            window_seconds=self._policy.demo_create_ip_window_seconds,
        )

    async def _check_sliding_window(
        self,
        *,
        key: str,
        scope: str,
        limit: int,
        window_seconds: int,
    ) -> RateLimitResult:
        window_ms = window_seconds * 1000
        member_id = secrets.token_hex(16)
        try:
            raw_result = await self._sliding_window_script(
                keys=[key],
                args=[window_ms, limit, member_id],
            )
        except (RedisError, OSError, TimeoutError):
            raise RedisUnavailableError("Rate limit backend is unavailable.") from None

        allowed = int(raw_result[0]) == 1
        current_count = int(raw_result[1])
        retry_after_sec = int(raw_result[2])
        if not allowed:
            raise RateLimitExceededError(
                scope=scope,
                retry_after_seconds=retry_after_sec,
                current_count=current_count,
                limit=limit,
            )

        return RateLimitResult(
            scope=scope,
            current_count=current_count,
            limit=limit,
            window_seconds=window_seconds,
        )

    async def reserve_login_attempt(self, *, email: str, ip_address: str) -> LoginReservation:
        """Reserve one login attempt against the account/IP failure budget."""
        account_ip_digest, owner_digest = self._derive_account_ip_digests(email, ip_address)
        fail_key = build_login_failure_key(account_ip_digest)
        resv_idx_key = build_login_reservation_index_key(account_ip_digest)
        reservation_id = secrets.token_urlsafe(32)
        resv_hash_key = build_login_reservation_hash_key(account_ip_digest, reservation_id)

        window_ms = self._policy.login_account_ip_window_seconds * 1000
        lease_ms = self._policy.login_reservation_lease_seconds * 1000
        limit = self._policy.login_account_ip_failure_limit

        try:
            raw_result = await self._reserve_login_script(
                keys=[fail_key, resv_idx_key, resv_hash_key],
                args=[window_ms, limit, lease_ms, reservation_id, owner_digest],
            )
        except (RedisError, OSError, TimeoutError):
            raise RedisUnavailableError("Rate limit backend is unavailable.") from None

        allowed = int(raw_result[0]) == 1
        current_count = int(raw_result[1])
        third_value = int(raw_result[2])
        if not allowed:
            raise RateLimitExceededError(
                scope="login_account_ip",
                retry_after_seconds=third_value,
                current_count=current_count,
                limit=limit,
            )

        return LoginReservation(
            reservation_id=reservation_id,
            account_ip_digest=account_ip_digest,
            owner_digest=owner_digest,
            expires_at_ms=third_value,
            current_count=current_count,
            limit=limit,
        )

    async def finalize_login_reservation(
        self,
        reservation: LoginReservation,
        *,
        succeeded: bool,
        email: str | None = None,
        ip_address: str | None = None,
    ) -> int:
        """Finalize a login reservation as succeeded or failed.

        Returns the current recorded failed-attempt count for the account/IP pair.
        Raises ``InvalidReservationError`` if the reservation is missing, already
        finalized, expired, or owned by a different account/IP identity.
        """
        if (email is None) != (ip_address is None):
            raise ValueError("Both email and ip_address must be provided when verifying ownership.")

        if email is not None and ip_address is not None:
            account_ip_digest, expected_owner = self._derive_account_ip_digests(email, ip_address)
            if not hmac.compare_digest(account_ip_digest, reservation.account_ip_digest):
                # Also allow Lua to see mismatch if caller targets the stored key space,
                # or fail immediately if key namespace itself differs. Using reservation's
                # key namespace ensures Lua checks stored owner and rejects without deleting.
                account_ip_digest = reservation.account_ip_digest
        else:
            account_ip_digest = reservation.account_ip_digest
            expected_owner = reservation.owner_digest

        fail_key = build_login_failure_key(account_ip_digest)
        resv_idx_key = build_login_reservation_index_key(account_ip_digest)
        resv_hash_key = build_login_reservation_hash_key(
            account_ip_digest,
            reservation.reservation_id,
        )

        window_ms = self._policy.login_account_ip_window_seconds * 1000
        failure_member_id = secrets.token_hex(16)
        is_failure = "0" if succeeded else "1"

        try:
            raw_result = await self._finalize_login_script(
                keys=[fail_key, resv_idx_key, resv_hash_key],
                args=[
                    reservation.reservation_id,
                    expected_owner,
                    is_failure,
                    window_ms,
                    failure_member_id,
                ],
            )
        except (RedisError, OSError, TimeoutError):
            raise RedisUnavailableError("Rate limit backend is unavailable.") from None

        status = int(raw_result[0])
        fail_count = int(raw_result[1])
        if status == 1:
            return fail_count
        if status == -1:
            raise InvalidReservationError(
                "Login reservation is missing or already finalized.",
                reason="missing_or_finalized",
            )
        if status == -2:
            raise InvalidReservationError(
                "Login reservation ownership mismatch.",
                reason="ownership_mismatch",
            )
        if status == -3:
            raise InvalidReservationError(
                "Login reservation has expired.",
                reason="expired",
            )
        raise RedisUnavailableError("Unexpected response from rate limit backend.")

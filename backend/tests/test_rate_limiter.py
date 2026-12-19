"""Unit and Redis integration tests for the authentication rate-limiter service."""

from __future__ import annotations

import asyncio
from dataclasses import replace
import os
import socket
import time

import pytest
from redis.asyncio import Redis
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import RedisError

from app.core.config import Settings
from app.core.rate_limiter import (
    DOMAIN_LOGIN_ACCOUNT_IP,
    DOMAIN_LOGIN_IP,
    DOMAIN_REGISTER_IP,
    DOMAIN_RESERVATION_OWNER,
    InvalidReservationError,
    LoginReservation,
    RateLimitConfigError,
    RateLimitExceededError,
    RateLimitPolicy,
    RedisRateLimiter,
    RedisUnavailableError,
    build_login_failure_key,
    build_login_ip_key,
    build_login_reservation_hash_key,
    build_login_reservation_index_key,
    build_register_ip_key,
    create_redis_client,
    derive_hmac_identifier,
    normalize_email,
    normalize_ip,
)

TEST_HMAC_SECRET = b"stage2-unit-test-hmac-secret-32-bytes-minimum"
TEST_HMAC_SECRET_STR = "stage2-unit-test-hmac-secret-32-bytes-minimum"
TEST_REDIS_URL = os.environ.get("TEST_REDIS_URL")


def _build_policy(
    *,
    login_ip_limit: int = 15,
    login_ip_window_seconds: int = 60,
    login_account_ip_failure_limit: int = 5,
    login_account_ip_window_seconds: int = 900,
    register_ip_limit: int = 5,
    register_ip_window_seconds: int = 900,
    login_reservation_lease_seconds: int = 120,
) -> RateLimitPolicy:
    return RateLimitPolicy(
        login_ip_limit=login_ip_limit,
        login_ip_window_seconds=login_ip_window_seconds,
        login_account_ip_failure_limit=login_account_ip_failure_limit,
        login_account_ip_window_seconds=login_account_ip_window_seconds,
        register_ip_limit=register_ip_limit,
        register_ip_window_seconds=register_ip_window_seconds,
        login_reservation_lease_seconds=login_reservation_lease_seconds,
    )


class _DummyScript:
    def __init__(self, handler) -> None:
        self._handler = handler

    async def __call__(self, *, keys, args):
        return await self._handler(keys=keys, args=args)


class _FailingRedis:
    """Minimal async Redis test double that raises configured errors on Lua calls."""

    def __init__(self, exc: BaseException) -> None:
        self._exc = exc

    def register_script(self, _script: str):
        exc = self._exc

        async def _raise(*, keys, args):
            raise exc

        return _DummyScript(_raise)


class _StaticResultRedis:
    """Minimal async Redis test double returning a predetermined script response."""

    def __init__(self, result) -> None:
        self._result = result

    def register_script(self, _script: str):
        result = self._result

        async def _return(*, keys, args):
            return result

        return _DummyScript(_return)


# ---------------------------------------------------------------------------
# Unit tests: identity normalization, HMAC derivation, key design, error safety
# ---------------------------------------------------------------------------


def test_email_normalization_matches_auth_rules() -> None:
    assert normalize_email("  Alice.Example+1@Domain.COM  ") == "alice.example+1@domain.com"
    assert normalize_email("alice@example.com") == "alice@example.com"

    with pytest.raises(ValueError):
        normalize_email("   ")


def test_ip_normalization_canonicalizes_ipv4_ipv6_and_mapped_addresses() -> None:
    assert normalize_ip(" 203.0.113.10 ") == "203.0.113.10"
    assert normalize_ip("2001:0db8:0000:0000:0000:0000:0000:0001") == "2001:db8::1"
    assert normalize_ip("[2001:0DB8::1]") == "2001:db8::1"
    assert normalize_ip("::ffff:203.0.113.10") == "203.0.113.10"

    with pytest.raises(ValueError) as bad_ip_err:
        normalize_ip("not-an-ip-secret-value")
    assert str(bad_ip_err.value) == "Invalid IP address."
    assert "not-an-ip-secret-value" not in str(bad_ip_err.value)
    assert bad_ip_err.value.__cause__ is None

    with pytest.raises(ValueError) as empty_ip_err:
        normalize_ip("")
    assert str(empty_ip_err.value) == "IP address must not be empty."


def test_hmac_determinism_domain_separation_and_unambiguous_encoding() -> None:
    d1 = derive_hmac_identifier(TEST_HMAC_SECRET, DOMAIN_LOGIN_IP, "203.0.113.10")
    d2 = derive_hmac_identifier(TEST_HMAC_SECRET, DOMAIN_LOGIN_IP, "203.0.113.10")
    assert d1 == d2
    assert len(d1) == 64

    # Different domains yield distinct digests even for identical inputs.
    d_reg = derive_hmac_identifier(TEST_HMAC_SECRET, DOMAIN_REGISTER_IP, "203.0.113.10")
    d_acct = derive_hmac_identifier(TEST_HMAC_SECRET, DOMAIN_LOGIN_ACCOUNT_IP, "203.0.113.10")
    d_owner = derive_hmac_identifier(TEST_HMAC_SECRET, DOMAIN_RESERVATION_OWNER, "203.0.113.10")
    assert len({d1, d_reg, d_acct, d_owner}) == 4

    # Different secrets yield distinct digests.
    d_other_secret = derive_hmac_identifier(
        b"different-hmac-secret-32-bytes-minimum!!",
        DOMAIN_LOGIN_IP,
        "203.0.113.10",
    )
    assert d_other_secret != d1

    # Length-prefixed encoding avoids concatenation collisions ("a:b","c" vs "a","b:c").
    pair_a = derive_hmac_identifier(TEST_HMAC_SECRET, DOMAIN_LOGIN_ACCOUNT_IP, "a:b", "c")
    pair_b = derive_hmac_identifier(TEST_HMAC_SECRET, DOMAIN_LOGIN_ACCOUNT_IP, "a", "b:c")
    assert pair_a != pair_b


def test_redis_keys_do_not_expose_raw_email_or_ip() -> None:
    raw_email = "Victim.User@Example.COM"
    raw_ip = "198.51.100.77"
    limiter = RedisRateLimiter(
        redis_client=_StaticResultRedis([1, 1, 0]),  # type: ignore[arg-type]
        hmac_secret=TEST_HMAC_SECRET,
        policy=_build_policy(),
    )

    login_key = limiter.login_ip_key(raw_ip)
    register_key = limiter.register_ip_key(raw_ip)
    acct_digest = derive_hmac_identifier(
        TEST_HMAC_SECRET,
        DOMAIN_LOGIN_ACCOUNT_IP,
        normalize_email(raw_email),
        normalize_ip(raw_ip),
    )
    fail_key = build_login_failure_key(acct_digest)
    resv_idx_key = build_login_reservation_index_key(acct_digest)
    resv_hash_key = build_login_reservation_hash_key(acct_digest, "resv-id-123")

    for key in (login_key, register_key, fail_key, resv_idx_key, resv_hash_key):
        lower_key = key.lower()
        assert key.startswith("rl:v1:")
        assert "victim" not in lower_key
        assert "example.com" not in lower_key
        assert raw_ip not in key
        assert TEST_HMAC_SECRET_STR not in key

    assert login_key != register_key
    assert limiter.login_ip_key(" 198.51.100.77 ") == login_key
    assert limiter.login_ip_key("::ffff:198.51.100.77") == login_key


def test_rate_limiter_configuration_errors_and_secret_safety() -> None:
    settings_no_redis = Settings(
        ENVIRONMENT="development",
        RATE_LIMIT_HMAC_SECRET=TEST_HMAC_SECRET_STR,
    )
    with pytest.raises(RateLimitConfigError):
        create_redis_client(settings_no_redis)

    settings_no_secret = Settings(
        ENVIRONMENT="development",
        REDIS_URL="redis://:topsecret-password@localhost:6379/0",
    )
    with pytest.raises(RateLimitConfigError):
        RedisRateLimiter.from_settings(settings_no_secret)

    # Bad URL scheme at client creation never echoes secret credentials.
    settings_fake_bad = Settings.model_construct(
        ENVIRONMENT="development",
        REDIS_URL=settings_no_secret.REDIS_URL,
        RATE_LIMIT_HMAC_SECRET=settings_no_redis.RATE_LIMIT_HMAC_SECRET,
    )
    # Valid redis:// URL constructs client lazily without connecting.
    client = create_redis_client(settings_fake_bad)
    assert isinstance(client, Redis)

    # Empty HMAC secret is rejected.
    with pytest.raises(RateLimitConfigError):
        RedisRateLimiter(
            redis_client=client,
            hmac_secret=b"",
            policy=_build_policy(),
        )


def test_redis_unavailable_raises_typed_error_without_leaking_details() -> None:
    secret_url_detail = "redis://:super-secret-pass@redis.internal:6379/0"
    for exc in (
        RedisConnectionError(f"Connection failed to {secret_url_detail}"),
        RedisError(f"Command failed for victim@example.com on {secret_url_detail}"),
        TimeoutError(f"Timed out talking to {secret_url_detail}"),
        OSError(f"Socket error {secret_url_detail}"),
    ):
        limiter = RedisRateLimiter(
            redis_client=_FailingRedis(exc),  # type: ignore[arg-type]
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(),
        )

        with pytest.raises(RedisUnavailableError) as login_err:
            asyncio.run(limiter.check_login_ip("203.0.113.10"))
        assert "super-secret-pass" not in str(login_err.value)
        assert "redis://" not in str(login_err.value)

        with pytest.raises(RedisUnavailableError) as reg_err:
            asyncio.run(limiter.check_register_ip("203.0.113.10"))
        assert "super-secret-pass" not in str(reg_err.value)

        with pytest.raises(RedisUnavailableError) as resv_err:
            asyncio.run(
                limiter.reserve_login_attempt(
                    email="victim@example.com",
                    ip_address="203.0.113.10",
                )
            )
        assert "victim@example.com" not in str(resv_err.value)
        assert "super-secret-pass" not in str(resv_err.value)

        reservation = LoginReservation(
            reservation_id="dummy-id",
            account_ip_digest="a" * 64,
            owner_digest="b" * 64,
            expires_at_ms=9999999999999,
            current_count=1,
            limit=5,
        )
        with pytest.raises(RedisUnavailableError):
            asyncio.run(limiter.finalize_login_reservation(reservation, succeeded=False))


def test_finalize_requires_paired_email_and_ip_when_overriding_owner() -> None:
    limiter = RedisRateLimiter(
        redis_client=_StaticResultRedis([1, 0]),  # type: ignore[arg-type]
        hmac_secret=TEST_HMAC_SECRET,
        policy=_build_policy(),
    )
    reservation = LoginReservation(
        reservation_id="resv-1",
        account_ip_digest="a" * 64,
        owner_digest="b" * 64,
        expires_at_ms=9999999999999,
        current_count=1,
        limit=5,
    )
    with pytest.raises(ValueError):
        asyncio.run(
            limiter.finalize_login_reservation(
                reservation,
                succeeded=True,
                email="user@example.com",
            )
        )


def test_unexpected_finalize_script_status_raises_unavailable() -> None:
    limiter = RedisRateLimiter(
        redis_client=_StaticResultRedis([-99, 0]),  # type: ignore[arg-type]
        hmac_secret=TEST_HMAC_SECRET,
        policy=_build_policy(),
    )
    reservation = LoginReservation(
        reservation_id="resv-1",
        account_ip_digest="a" * 64,
        owner_digest="b" * 64,
        expires_at_ms=9999999999999,
        current_count=1,
        limit=5,
    )
    with pytest.raises(RedisUnavailableError):
        asyncio.run(limiter.finalize_login_reservation(reservation, succeeded=True))


# ---------------------------------------------------------------------------
# Integration & concurrency tests against an isolated Redis instance
# ---------------------------------------------------------------------------


requires_test_redis = pytest.mark.skipif(
    not TEST_REDIS_URL,
    reason="TEST_REDIS_URL is not configured for isolated Redis integration tests.",
)


async def _run_with_clean_redis(coro_factory):
    assert TEST_REDIS_URL is not None
    client = Redis.from_url(TEST_REDIS_URL, decode_responses=False)
    try:
        await client.flushdb()
        return await coro_factory(client)
    finally:
        await client.flushdb()
        await client.aclose()


@requires_test_redis
def test_redis_login_ip_threshold_ttl_and_key_privacy() -> None:
    async def _scenario(client: Redis) -> None:
        policy = _build_policy(login_ip_limit=15, login_ip_window_seconds=60)
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=policy,
        )

        for expected in range(1, 16):
            res = await limiter.check_login_ip("203.0.113.10")
            assert res.scope == "login_ip"
            assert res.current_count == expected
            assert res.limit == 15

        with pytest.raises(RateLimitExceededError) as exc_info:
            await limiter.check_login_ip("203.0.113.10")
        assert exc_info.value.scope == "login_ip"
        assert 1 <= exc_info.value.retry_after_seconds <= 60
        assert exc_info.value.current_count == 15

        # Different IPv6/IPv4 normalization maps ::ffff:203.0.113.10 to the same bucket.
        with pytest.raises(RateLimitExceededError):
            await limiter.check_login_ip("::ffff:203.0.113.10")

        # Separate IP still has fresh budget.
        other = await limiter.check_login_ip("203.0.113.11")
        assert other.current_count == 1

        # Verify TTL and absence of raw IPs in Redis keys.
        keys = await client.keys("*")
        assert len(keys) == 2
        for raw_key in keys:
            key_str = raw_key.decode("utf-8")
            assert "203.0.113" not in key_str
            pttl = await client.pttl(raw_key)
            assert 0 < pttl <= 60_000

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_register_ip_threshold_and_ttl() -> None:
    async def _scenario(client: Redis) -> None:
        policy = _build_policy(register_ip_limit=5, register_ip_window_seconds=900)
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=policy,
        )

        for expected in range(1, 6):
            res = await limiter.check_register_ip("2001:0db8::1")
            assert res.scope == "register_ip"
            assert res.current_count == expected

        # Same IPv6 address in expanded form shares the same normalized key.
        with pytest.raises(RateLimitExceededError) as exc_info:
            await limiter.check_register_ip("2001:0db8:0000:0000:0000:0000:0000:0001")
        assert exc_info.value.scope == "register_ip"
        assert 1 <= exc_info.value.retry_after_seconds <= 900

        keys = await client.keys("*")
        assert len(keys) == 1
        pttl = await client.pttl(keys[0])
        assert 0 < pttl <= 900_000

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_login_reservation_lifecycle_and_privacy() -> None:
    async def _scenario(client: Redis) -> None:
        policy = _build_policy(
            login_account_ip_failure_limit=5,
            login_account_ip_window_seconds=900,
            login_reservation_lease_seconds=120,
        )
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=policy,
        )
        email = "User.One@Example.com"
        ip_addr = "198.51.100.25"

        # 2 successful logins must NOT increase failed-attempt count.
        for _ in range(2):
            resv = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
            assert resv.current_count == 1
            fail_count = await limiter.finalize_login_reservation(resv, succeeded=True)
            assert fail_count == 0

        # 5 failed attempts consume the entire budget.
        for expected_failures in range(1, 6):
            resv = await limiter.reserve_login_attempt(
                email="  user.one@example.com ",
                ip_address=ip_addr,
            )
            assert resv.current_count == expected_failures
            fail_count = await limiter.finalize_login_reservation(resv, succeeded=False)
            assert fail_count == expected_failures

        # 6th attempt is rejected before verification.
        with pytest.raises(RateLimitExceededError) as exc_info:
            await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert exc_info.value.scope == "login_account_ip"
        assert 1 <= exc_info.value.retry_after_seconds <= 900

        # Verify no raw email or IP exists in Redis keys or hash fields.
        keys = await client.keys("*")
        assert len(keys) == 1  # Only fail ZSET remains; reservation keys cleaned up.
        key_str = keys[0].decode("utf-8")
        assert "user.one" not in key_str.lower()
        assert "example.com" not in key_str.lower()
        assert ip_addr not in key_str
        assert 0 < await client.pttl(keys[0]) <= 900_000

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_duplicate_finalization_and_ownership_validation() -> None:
    async def _scenario(client: Redis) -> None:
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(login_account_ip_failure_limit=5),
        )

        resv = await limiter.reserve_login_attempt(
            email="owner@example.com",
            ip_address="203.0.113.5",
        )

        # Inspect stored Redis hash fields to confirm no raw PII is stored.
        hash_key = build_login_reservation_hash_key(
            resv.account_ip_digest,
            resv.reservation_id,
        )
        hash_fields = await client.hgetall(hash_key)
        assert hash_fields[b"owner"].decode("utf-8") == resv.owner_digest
        assert "owner@example.com" not in str(hash_fields)
        assert "203.0.113.5" not in str(hash_fields)

        # Another account/IP cannot finalize this reservation, and reservation stays intact.
        with pytest.raises(InvalidReservationError) as wrong_owner:
            await limiter.finalize_login_reservation(
                resv,
                succeeded=False,
                email="attacker@example.com",
                ip_address="203.0.113.5",
            )
        assert wrong_owner.value.reason == "ownership_mismatch"

        # Tampered owner_digest on reservation object is also rejected safely.
        tampered = replace(resv, owner_digest="0" * 64)
        with pytest.raises(InvalidReservationError) as tampered_err:
            await limiter.finalize_login_reservation(tampered, succeeded=False)
        assert tampered_err.value.reason == "ownership_mismatch"

        # Legitimate owner can still finalize once.
        fail_count = await limiter.finalize_login_reservation(
            resv,
            succeeded=False,
            email="owner@example.com",
            ip_address="203.0.113.5",
        )
        assert fail_count == 1

        # Second finalization is rejected and does NOT add a second failure.
        with pytest.raises(InvalidReservationError) as dup_err:
            await limiter.finalize_login_reservation(resv, succeeded=False)
        assert dup_err.value.reason == "missing_or_finalized"

        # Confirm only 1 failure was recorded (4 remaining out of 5).
        fail_key = build_login_failure_key(resv.account_ip_digest)
        assert await client.zcard(fail_key) == 1

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_reservation_expiration_and_sliding_window_time_recovery() -> None:
    async def _scenario(client: Redis) -> None:
        short_policy = _build_policy(
            login_ip_limit=2,
            login_ip_window_seconds=1,
            login_account_ip_failure_limit=2,
            login_account_ip_window_seconds=2,
            login_reservation_lease_seconds=1,
        )
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=short_policy,
        )

        # Sliding window uses Redis server TIME: exhaust 2 slots, reject 3rd, wait 1.15s, recover.
        await limiter.check_login_ip("198.51.100.88")
        await limiter.check_login_ip("198.51.100.88")
        with pytest.raises(RateLimitExceededError):
            await limiter.check_login_ip("198.51.100.88")

        await asyncio.sleep(1.15)
        recovered_ip = await limiter.check_login_ip("198.51.100.88")
        assert recovered_ip.current_count == 1

        # Abandoned reservations recover after lease expires without permanent lockout.
        r1 = await limiter.reserve_login_attempt(
            email="lease@example.com",
            ip_address="198.51.100.88",
        )
        r2 = await limiter.reserve_login_attempt(
            email="lease@example.com",
            ip_address="198.51.100.88",
        )
        assert r1.reservation_id != r2.reservation_id
        with pytest.raises(RateLimitExceededError):
            await limiter.reserve_login_attempt(
                email="lease@example.com",
                ip_address="198.51.100.88",
            )

        # Wait past the 1s lease.
        await asyncio.sleep(1.15)

        # Attempting to finalize expired reservation fails cleanly.
        with pytest.raises(InvalidReservationError) as exp_err:
            await limiter.finalize_login_reservation(r1, succeeded=False)
        assert exp_err.value.reason in {"expired", "missing_or_finalized"}

        # Account/IP is no longer blocked and can reserve again.
        r3 = await limiter.reserve_login_attempt(
            email="lease@example.com",
            ip_address="198.51.100.88",
        )
        assert r3.current_count == 1
        assert await limiter.finalize_login_reservation(r3, succeeded=True) == 0

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_lua_atomicity_under_concurrency() -> None:
    async def _scenario(client: Redis) -> None:
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(
                login_ip_limit=15,
                login_account_ip_failure_limit=5,
            ),
        )

        # 30 concurrent login IP requests against limit=15 must allow strictly 15.
        ip_results = await asyncio.gather(
            *[limiter.check_login_ip("203.0.113.99") for _ in range(30)],
            return_exceptions=True,
        )
        ip_allowed = [r for r in ip_results if not isinstance(r, BaseException)]
        ip_denied = [r for r in ip_results if isinstance(r, RateLimitExceededError)]
        assert len(ip_allowed) == 15
        assert len(ip_denied) == 15

        # 20 concurrent reservation attempts against limit=5 must reserve strictly 5.
        resv_results = await asyncio.gather(
            *[
                limiter.reserve_login_attempt(
                    email="concurrent@example.com",
                    ip_address="203.0.113.99",
                )
                for _ in range(20)
            ],
            return_exceptions=True,
        )
        reservations = [r for r in resv_results if isinstance(r, LoginReservation)]
        resv_denied = [r for r in resv_results if isinstance(r, RateLimitExceededError)]
        assert len(reservations) == 5
        assert len(resv_denied) == 15
        assert len({r.reservation_id for r in reservations}) == 5

        # 10 concurrent finalizations of the SAME reservation must succeed strictly once.
        target = reservations[0]
        fin_results = await asyncio.gather(
            *[limiter.finalize_login_reservation(target, succeeded=False) for _ in range(10)],
            return_exceptions=True,
        )
        fin_success = [r for r in fin_results if isinstance(r, int)]
        fin_rejected = [r for r in fin_results if isinstance(r, InvalidReservationError)]
        assert fin_success == [1]
        assert len(fin_rejected) == 9

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_time_consistency_sanity() -> None:
    async def _scenario(client: Redis) -> None:
        server_time = await client.time()
        server_sec = int(server_time[0])
        assert abs(server_sec - int(time.time())) < 3600

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_staggered_reservation_expiration() -> None:
    async def _scenario(client: Redis) -> None:
        policy = _build_policy(
            login_account_ip_failure_limit=2,
            login_account_ip_window_seconds=10,
            login_reservation_lease_seconds=1,
        )
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=policy,
        )
        email = "staggered@example.com"
        ip_addr = "203.0.113.41"

        r1 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        await asyncio.sleep(0.55)
        r2 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert r2.current_count == 2

        # Limit (2) reached while both r1 and r2 are active.
        with pytest.raises(RateLimitExceededError) as exc_info:
            await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert exc_info.value.scope == "login_account_ip"

        # Wait until r1 (~1.15s old) has expired while r2 (~0.60s old) remains active.
        await asyncio.sleep(0.60)

        # Expired r1 cannot be finalized as a failure.
        with pytest.raises(InvalidReservationError) as r1_err:
            await limiter.finalize_login_reservation(r1, succeeded=False)
        assert r1_err.value.reason in {"expired", "missing_or_finalized"}

        # r2 still occupies 1 slot, so a new reservation r3 gets slot 2 of 2.
        r3 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert r3.current_count == 2

        # r2 can still be finalized successfully without adding failures.
        fail_count = await limiter.finalize_login_reservation(r2, succeeded=True)
        assert fail_count == 0
        assert await limiter.finalize_login_reservation(r3, succeeded=True) == 0

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_stale_resv_idx_cleanup_preserves_other_active_reservations() -> None:
    async def _scenario(client: Redis) -> None:
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(
                login_account_ip_failure_limit=3,
                login_reservation_lease_seconds=30,
            ),
        )
        email = "stale-idx@example.com"
        ip_addr = "203.0.113.42"

        r1 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        r2 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        resv_idx_key = build_login_reservation_index_key(r1.account_ip_digest)
        r1_hash_key = build_login_reservation_hash_key(r1.account_ip_digest, r1.reservation_id)

        # Simulate r1's hash key having expired while resv_idx remains alive for r2.
        await client.delete(r1_hash_key)
        assert await client.zscore(resv_idx_key, r1.reservation_id) is not None

        with pytest.raises(InvalidReservationError) as err:
            await limiter.finalize_login_reservation(r1, succeeded=False)
        assert err.value.reason == "missing_or_finalized"

        # r1 must be removed from resv_idx, while r2 remains intact and finalizable.
        assert await client.zscore(resv_idx_key, r1.reservation_id) is None
        assert await client.zscore(resv_idx_key, r2.reservation_id) is not None
        assert await limiter.finalize_login_reservation(r2, succeeded=True) == 0

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_combined_failures_and_active_reservations() -> None:
    async def _scenario(client: Redis) -> None:
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(
                login_account_ip_failure_limit=5,
                login_account_ip_window_seconds=900,
                login_reservation_lease_seconds=120,
            ),
        )
        email = "combined@example.com"
        ip_addr = "203.0.113.43"

        # Record 3 failed attempts.
        for expected in range(1, 4):
            resv = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
            assert await limiter.finalize_login_reservation(resv, succeeded=False) == expected

        # Add 2 concurrent active reservations so failures + active = 5.
        r4 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        r5 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert r4.current_count == 4
        assert r5.current_count == 5

        with pytest.raises(RateLimitExceededError) as exc_info:
            await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert exc_info.value.scope == "login_account_ip"
        assert exc_info.value.current_count == 5

        # Finalizing r4 as successful frees one active slot without erasing the 3 failures.
        fail_count = await limiter.finalize_login_reservation(r4, succeeded=True)
        assert fail_count == 3

        r6 = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert r6.current_count == 5

        assert await limiter.finalize_login_reservation(r5, succeeded=True) == 3
        assert await limiter.finalize_login_reservation(r6, succeeded=True) == 3
        fail_key = build_login_failure_key(r6.account_ip_digest)
        assert await client.zcard(fail_key) == 3

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_failure_window_expiration() -> None:
    async def _scenario(client: Redis) -> None:
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(
                login_account_ip_failure_limit=2,
                login_account_ip_window_seconds=1,
                login_reservation_lease_seconds=1,
            ),
        )
        email = "fail-window@example.com"
        ip_addr = "203.0.113.44"

        for expected in range(1, 3):
            resv = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
            assert await limiter.finalize_login_reservation(resv, succeeded=False) == expected

        with pytest.raises(RateLimitExceededError):
            await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)

        await asyncio.sleep(1.15)

        recovered = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert recovered.current_count == 1
        assert await limiter.finalize_login_reservation(recovered, succeeded=True) == 0

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_ttl_refresh_and_active_reservation_ttls() -> None:
    async def _scenario(client: Redis) -> None:
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(
                login_ip_limit=5,
                login_ip_window_seconds=2,
                register_ip_limit=5,
                register_ip_window_seconds=2,
                login_account_ip_failure_limit=5,
                login_reservation_lease_seconds=2,
            ),
        )
        ip_addr = "203.0.113.45"

        # Login IP TTL decays and refreshes on subsequent allowed request.
        await limiter.check_login_ip(ip_addr)
        login_key = limiter.login_ip_key(ip_addr)
        login_pttl_initial = await client.pttl(login_key)
        assert 0 < login_pttl_initial <= 2000

        await asyncio.sleep(0.75)
        login_pttl_aged = await client.pttl(login_key)
        assert 0 < login_pttl_aged < login_pttl_initial

        await limiter.check_login_ip(ip_addr)
        login_pttl_refreshed = await client.pttl(login_key)
        assert login_pttl_refreshed > login_pttl_aged
        assert 1200 < login_pttl_refreshed <= 2000

        # Registration IP TTL decays and refreshes on subsequent allowed request.
        await limiter.check_register_ip(ip_addr)
        register_key = limiter.register_ip_key(ip_addr)
        reg_pttl_initial = await client.pttl(register_key)
        assert 0 < reg_pttl_initial <= 2000

        await asyncio.sleep(0.75)
        reg_pttl_aged = await client.pttl(register_key)
        assert 0 < reg_pttl_aged < reg_pttl_initial

        await limiter.check_register_ip(ip_addr)
        reg_pttl_refreshed = await client.pttl(register_key)
        assert reg_pttl_refreshed > reg_pttl_aged
        assert 1200 < reg_pttl_refreshed <= 2000

        # Active reservation index and hash TTL behavior while reservations are active.
        r1 = await limiter.reserve_login_attempt(email="ttl@example.com", ip_address=ip_addr)
        idx_key = build_login_reservation_index_key(r1.account_ip_digest)
        r1_hash = build_login_reservation_hash_key(r1.account_ip_digest, r1.reservation_id)
        assert 0 < await client.pttl(idx_key) <= 2000
        assert 0 < await client.pttl(r1_hash) <= 2000

        await asyncio.sleep(0.75)
        idx_pttl_aged = await client.pttl(idx_key)
        r1_pttl_aged = await client.pttl(r1_hash)
        assert 0 < idx_pttl_aged < 1600
        assert 0 < r1_pttl_aged < 1600

        r2 = await limiter.reserve_login_attempt(email="ttl@example.com", ip_address=ip_addr)
        r2_hash = build_login_reservation_hash_key(r2.account_ip_digest, r2.reservation_id)
        idx_pttl_refreshed = await client.pttl(idx_key)
        assert idx_pttl_refreshed > idx_pttl_aged
        assert 1200 < idx_pttl_refreshed <= 2000
        assert 1200 < await client.pttl(r2_hash) <= 2000
        assert await client.pttl(r1_hash) > 0

        await limiter.finalize_login_reservation(r1, succeeded=True)
        await limiter.finalize_login_reservation(r2, succeeded=True)

    asyncio.run(_run_with_clean_redis(_scenario))


def test_redis_real_connection_failure_raises_unavailable_without_secrets() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        unused_port = probe.getsockname()[1]

    secret_password = "real-redis-secret-password"
    settings = Settings(
        ENVIRONMENT="development",
        REDIS_URL=f"redis://:{secret_password}@127.0.0.1:{unused_port}/0",
        RATE_LIMIT_HMAC_SECRET=TEST_HMAC_SECRET_STR,
        REDIS_CONNECT_TIMEOUT_SECONDS=0.25,
        REDIS_SOCKET_TIMEOUT_SECONDS=0.25,
    )

    async def _scenario() -> None:
        limiter = RedisRateLimiter.from_settings(settings)
        try:
            with pytest.raises(RedisUnavailableError) as login_err:
                await limiter.check_login_ip("203.0.113.50")
            assert secret_password not in str(login_err.value)
            assert "redis://" not in str(login_err.value)

            with pytest.raises(RedisUnavailableError) as reg_err:
                await limiter.check_register_ip("203.0.113.50")
            assert secret_password not in str(reg_err.value)

            with pytest.raises(RedisUnavailableError) as resv_err:
                await limiter.reserve_login_attempt(
                    email="conn-fail@example.com",
                    ip_address="203.0.113.50",
                )
            assert secret_password not in str(resv_err.value)
            assert "conn-fail@example.com" not in str(resv_err.value)
            assert "203.0.113.50" not in str(resv_err.value)
        finally:
            await limiter._redis.aclose()

    asyncio.run(_scenario())


@requires_test_redis
def test_redis_concurrent_register_ip_and_mixed_reserve_finalize_concurrency() -> None:
    async def _scenario(client: Redis) -> None:
        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(
                register_ip_limit=5,
                login_account_ip_failure_limit=5,
                login_reservation_lease_seconds=30,
            ),
        )

        # 12 concurrent registration IP attempts against limit=5 must allow strictly 5.
        reg_results = await asyncio.gather(
            *[limiter.check_register_ip("203.0.113.60") for _ in range(12)],
            return_exceptions=True,
        )
        reg_allowed = [r for r in reg_results if not isinstance(r, BaseException)]
        reg_denied = [r for r in reg_results if isinstance(r, RateLimitExceededError)]
        assert len(reg_allowed) == 5
        assert len(reg_denied) == 7

        # Mixed reserve + finalize concurrency: start with 4 failures and 1 active reservation.
        email = "mixed-race@example.com"
        ip_addr = "203.0.113.60"
        for _ in range(4):
            resv = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
            await limiter.finalize_login_reservation(resv, succeeded=False)

        active = await limiter.reserve_login_attempt(email=email, ip_address=ip_addr)
        assert active.current_count == 5

        mixed_results = await asyncio.gather(
            limiter.finalize_login_reservation(active, succeeded=True),
            *[limiter.reserve_login_attempt(email=email, ip_address=ip_addr) for _ in range(8)],
            return_exceptions=True,
        )
        assert mixed_results[0] == 4
        granted = [r for r in mixed_results[1:] if isinstance(r, LoginReservation)]
        rejected = [r for r in mixed_results[1:] if isinstance(r, RateLimitExceededError)]
        assert len(granted) <= 1
        assert len(granted) + len(rejected) == 8

    asyncio.run(_run_with_clean_redis(_scenario))


@requires_test_redis
def test_redis_exact_expiration_boundary_and_server_time_independence(monkeypatch) -> None:
    async def _scenario(client: Redis) -> None:
        # Skew client clock far into the past; Redis Lua must rely exclusively on server TIME.
        monkeypatch.setattr(time, "time", lambda: 0.0)

        limiter = RedisRateLimiter(
            redis_client=client,
            hmac_secret=TEST_HMAC_SECRET,
            policy=_build_policy(
                login_ip_limit=2,
                login_ip_window_seconds=1,
                login_account_ip_failure_limit=2,
                login_account_ip_window_seconds=10,
                login_reservation_lease_seconds=10,
            ),
        )

        # Verify server TIME drives sliding window and retry_after >= 1s clamping.
        r_ip_1 = await limiter.check_login_ip("203.0.113.70")
        r_ip_2 = await limiter.check_login_ip("203.0.113.70")
        assert (r_ip_1.current_count, r_ip_2.current_count) == (1, 2)
        with pytest.raises(RateLimitExceededError) as exc_info:
            await limiter.check_login_ip("203.0.113.70")
        assert exc_info.value.retry_after_seconds == 1

        # Verify exact Lua expiration branch (stored_exp <= now_ms -> status -3, cleanup, no failure).
        resv = await limiter.reserve_login_attempt(
            email="boundary@example.com",
            ip_address="203.0.113.70",
        )
        t_sec, t_usec = await client.time()
        server_now_ms = int(t_sec) * 1000 + int(t_usec) // 1000
        assert resv.expires_at_ms > server_now_ms

        hash_key = build_login_reservation_hash_key(resv.account_ip_digest, resv.reservation_id)
        idx_key = build_login_reservation_index_key(resv.account_ip_digest)
        fail_key = build_login_failure_key(resv.account_ip_digest)

        await client.hset(hash_key, "expires_at_ms", str(server_now_ms))
        with pytest.raises(InvalidReservationError) as exp_err:
            await limiter.finalize_login_reservation(resv, succeeded=False)
        assert exp_err.value.reason == "expired"
        assert await client.exists(hash_key) == 0
        assert await client.zscore(idx_key, resv.reservation_id) is None
        assert await client.zcard(fail_key) == 0

    asyncio.run(_run_with_clean_redis(_scenario))

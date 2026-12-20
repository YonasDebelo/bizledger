"""Focused integration, concurrency, proxy, error, and cancellation tests for Stage 4 auth rate limiting."""

from __future__ import annotations

import asyncio
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
import logging
import os
import threading
import time

from fastapi.testclient import TestClient
import httpx
import pytest
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings
from app.core.database import get_db
from app.core.rate_limiter import (
    InvalidReservationError,
    LoginReservation,
    RateLimitExceededError,
    RateLimitPolicy,
    RateLimitResult,
    RedisRateLimiter,
    RedisUnavailableError,
)
from app.main import create_app
from app.models.user import User
from app.services import auth_service

TEST_REDIS_URL = os.environ.get("TEST_REDIS_URL")
TEST_HMAC_SECRET = "stage4-auth-rate-limit-hmac-secret-at-least-32-chars"
TEST_JWT_SECRET = "stage4-auth-rate-limit-jwt-secret-at-least-32-chars!"


def _make_rate_limited_settings(
    *,
    env: str = "production",
    trusted_proxies: list[str] | None = None,
    allowed_hosts: list[str] | None = None,
    cors_origins: list[str] | None = None,
    redis_url: str | None = None,
    login_ip_limit: int = 15,
    login_ip_window_seconds: int = 60,
    login_account_ip_failure_limit: int = 5,
    login_account_ip_window_seconds: int = 900,
    register_ip_limit: int = 5,
    register_ip_window_seconds: int = 900,
) -> Settings:
    if env == "production":
        return Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL="postgresql+psycopg://app:prod-pass@db.bizledger.internal:5432/bizledger",
            JWT_SECRET_KEY=TEST_JWT_SECRET,
            CORS_ORIGINS=cors_origins or ["https://app.bizledger.example"],
            ALLOWED_HOSTS=allowed_hosts or ["api.bizledger.example"],
            TRUSTED_PROXIES=trusted_proxies or [],
            RATE_LIMIT_ENABLED=True,
            REDIS_URL=redis_url or "rediss://redisuser:prod-redis-pass@redis.bizledger.internal:6379/0",
            RATE_LIMIT_HMAC_SECRET=TEST_HMAC_SECRET,
            LOGIN_IP_LIMIT=login_ip_limit,
            LOGIN_IP_WINDOW_SECONDS=login_ip_window_seconds,
            LOGIN_ACCOUNT_IP_FAILURE_LIMIT=login_account_ip_failure_limit,
            LOGIN_ACCOUNT_IP_WINDOW_SECONDS=login_account_ip_window_seconds,
            REGISTER_IP_LIMIT=register_ip_limit,
            REGISTER_IP_WINDOW_SECONDS=register_ip_window_seconds,
        )
    return Settings(
        _env_file=None,
        ENV=env,
        ALLOWED_HOSTS=allowed_hosts or ["localhost", "127.0.0.1", "testserver"],
        CORS_ORIGINS=cors_origins or ["http://localhost:5173", "http://127.0.0.1:5173"],
        TRUSTED_PROXIES=trusted_proxies or [],
        RATE_LIMIT_ENABLED=True,
        REDIS_URL=redis_url or "redis://:dev-redis-pass@localhost:6379/0",
        RATE_LIMIT_HMAC_SECRET=TEST_HMAC_SECRET,
        LOGIN_IP_LIMIT=login_ip_limit,
        LOGIN_IP_WINDOW_SECONDS=login_ip_window_seconds,
        LOGIN_ACCOUNT_IP_FAILURE_LIMIT=login_account_ip_failure_limit,
        LOGIN_ACCOUNT_IP_WINDOW_SECONDS=login_account_ip_window_seconds,
        REGISTER_IP_LIMIT=register_ip_limit,
        REGISTER_IP_WINDOW_SECONDS=register_ip_window_seconds,
    )


class _DummyRedisClient:
    """Async Redis client stub used when an in-memory fake limiter replaces app.state.rate_limiter."""

    def register_script(self, _script: str):
        async def _noop(*, keys, args):
            return [1, 1, 0]

        return _noop

    async def aclose(self) -> None:
        return None


@dataclass
class _StubFinalizeCall:
    reservation_id: str
    succeeded: bool
    email: str | None
    ip_address: str | None


class _FakeRateLimiter:
    """Deterministic in-memory RedisRateLimiter stand-in for edge, error, and spy tests."""

    def __init__(
        self,
        *,
        policy: RateLimitPolicy | None = None,
        login_ip_error: Exception | None = None,
        register_ip_error: Exception | None = None,
        reserve_error: Exception | None = None,
        finalize_error: Exception | None = None,
    ) -> None:
        self.policy = policy or RateLimitPolicy(
            login_ip_limit=15,
            login_ip_window_seconds=60,
            login_account_ip_failure_limit=5,
            login_account_ip_window_seconds=900,
            register_ip_limit=5,
            register_ip_window_seconds=900,
            login_reservation_lease_seconds=120,
        )
        self.login_ip_error = login_ip_error
        self.register_ip_error = register_ip_error
        self.reserve_error = reserve_error
        self.finalize_error = finalize_error

        self.login_ip_counts: dict[str, int] = {}
        self.register_ip_counts: dict[str, int] = {}
        self.failures: dict[tuple[str, str], int] = {}
        self.active_reservations: dict[str, tuple[str, str]] = {}
        self.finalize_calls: list[_StubFinalizeCall] = []
        self._resv_seq = 0

    async def check_login_ip(self, ip_address: str) -> RateLimitResult:
        if self.login_ip_error is not None:
            raise self.login_ip_error
        count = self.login_ip_counts.get(ip_address, 0)
        if count >= self.policy.login_ip_limit:
            raise RateLimitExceededError(
                scope="login_ip",
                retry_after_seconds=42,
                current_count=count,
                limit=self.policy.login_ip_limit,
            )
        self.login_ip_counts[ip_address] = count + 1
        return RateLimitResult(
            scope="login_ip",
            current_count=count + 1,
            limit=self.policy.login_ip_limit,
            window_seconds=self.policy.login_ip_window_seconds,
        )

    async def check_register_ip(self, ip_address: str) -> RateLimitResult:
        if self.register_ip_error is not None:
            raise self.register_ip_error
        count = self.register_ip_counts.get(ip_address, 0)
        if count >= self.policy.register_ip_limit:
            raise RateLimitExceededError(
                scope="register_ip",
                retry_after_seconds=123,
                current_count=count,
                limit=self.policy.register_ip_limit,
            )
        self.register_ip_counts[ip_address] = count + 1
        return RateLimitResult(
            scope="register_ip",
            current_count=count + 1,
            limit=self.policy.register_ip_limit,
            window_seconds=self.policy.register_ip_window_seconds,
        )

    async def reserve_login_attempt(self, *, email: str, ip_address: str) -> LoginReservation:
        if self.reserve_error is not None:
            raise self.reserve_error
        key = (email.strip().lower(), ip_address)
        fail_count = self.failures.get(key, 0)
        active_count = sum(1 for item in self.active_reservations.values() if item == key)
        if fail_count + active_count >= self.policy.login_account_ip_failure_limit:
            raise RateLimitExceededError(
                scope="login_account_ip",
                retry_after_seconds=300,
                current_count=fail_count + active_count,
                limit=self.policy.login_account_ip_failure_limit,
            )
        self._resv_seq += 1
        resv_id = f"fake-resv-{self._resv_seq}"
        self.active_reservations[resv_id] = key
        return LoginReservation(
            reservation_id=resv_id,
            account_ip_digest=f"digest-{key[0]}-{key[1]}",
            owner_digest=f"owner-{key[0]}-{key[1]}",
            expires_at_ms=int(time.time() * 1000) + 120_000,
            current_count=fail_count + active_count + 1,
            limit=self.policy.login_account_ip_failure_limit,
        )

    async def finalize_login_reservation(
        self,
        reservation: LoginReservation,
        *,
        succeeded: bool,
        email: str | None = None,
        ip_address: str | None = None,
    ) -> int:
        self.finalize_calls.append(
            _StubFinalizeCall(
                reservation_id=reservation.reservation_id,
                succeeded=succeeded,
                email=email,
                ip_address=ip_address,
            )
        )
        if self.finalize_error is not None:
            raise self.finalize_error
        key = self.active_reservations.pop(reservation.reservation_id, None)
        if key is None:
            raise InvalidReservationError(
                "Login reservation is missing or already finalized.",
                reason="missing_or_finalized",
            )
        if not succeeded:
            self.failures[key] = self.failures.get(key, 0) + 1
        return self.failures.get(key, 0)


def _attach_fake_app(
    db_session: Session,
    *,
    monkeypatch,
    fake_limiter: _FakeRateLimiter,
    trusted_proxies: list[str] | None = None,
):
    monkeypatch.setattr("app.main.create_redis_client", lambda _s: _DummyRedisClient())
    settings = _make_rate_limited_settings(trusted_proxies=trusted_proxies)
    application = create_app(settings)

    def _override_db() -> Generator[Session, None, None]:
        yield db_session

    application.dependency_overrides[get_db] = _override_db
    return application, fake_limiter


@contextmanager
def _enter_app_with_fake_limiter(
    application,
    fake_limiter: _FakeRateLimiter,
    **client_kwargs,
) -> Generator[TestClient, None, None]:
    with TestClient(
        application,
        base_url="https://api.bizledger.example",
        client=client_kwargs.pop("client", ("203.0.113.10", 50000)),
        **client_kwargs,
    ) as client:
        application.state.rate_limiter = fake_limiter
        yield client


def _create_user_in_session(db_session: Session, *, email: str, password: str) -> User:
    user = User(
        full_name="Test Owner",
        store_name="Test Store",
        email=email.strip().lower(),
        password_hash=auth_service.hash_password(password),
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


# ---------------------------------------------------------------------------
# IP-level limits (before DB/Argon2) and Account+IP limits
# ---------------------------------------------------------------------------


def test_login_ip_limit_blocks_before_db_and_argon2(db_session: Session, monkeypatch) -> None:
    fake_limiter = _FakeRateLimiter(
        policy=RateLimitPolicy(
            login_ip_limit=15,
            login_ip_window_seconds=60,
            login_account_ip_failure_limit=5,
            login_account_ip_window_seconds=900,
            register_ip_limit=5,
            register_ip_window_seconds=900,
            login_reservation_lease_seconds=120,
        )
    )
    auth_calls = 0
    dummy_calls = 0
    orig_auth = auth_service.authenticate_user
    orig_dummy = auth_service.verify_dummy_password

    def _spy_auth(db, email: str, password: str):
        nonlocal auth_calls
        auth_calls += 1
        return orig_auth(db, email, password)

    def _spy_dummy(plain_password: str):
        nonlocal dummy_calls
        dummy_calls += 1
        return orig_dummy(plain_password)

    monkeypatch.setattr("app.api.routes.auth.authenticate_user", _spy_auth)
    monkeypatch.setattr("app.services.auth_service.verify_dummy_password", _spy_dummy)

    application, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=fake_limiter)
    with _enter_app_with_fake_limiter(application, fake_limiter) as client:
        for i in range(15):
            resp = client.post(
                "/api/auth/login",
                json={"email": f"distinct-user-{i}@example.com", "password": "wrong-password"},
            )
            assert resp.status_code == 401

        assert auth_calls == 15
        assert dummy_calls == 15

        blocked = client.post(
            "/api/auth/login",
            json={"email": "distinct-user-15@example.com", "password": "wrong-password"},
        )
        assert blocked.status_code == 429
        assert int(blocked.headers["retry-after"]) == 42
        assert blocked.json()["detail"] == "Too many attempts. Please try again later."
        assert "login_ip" not in blocked.text
        # Must NOT touch DB or Argon2 once IP limit triggers.
        assert auth_calls == 15
        assert dummy_calls == 15


def test_register_ip_limit_blocks_before_db_and_hashing(db_session: Session, monkeypatch) -> None:
    fake_limiter = _FakeRateLimiter()
    reg_calls = 0
    hash_calls = 0
    orig_reg = auth_service.register_user
    orig_hash = auth_service.hash_password

    def _spy_reg(db, payload):
        nonlocal reg_calls
        reg_calls += 1
        return orig_reg(db, payload)

    def _spy_hash(plain_password: str) -> str:
        nonlocal hash_calls
        hash_calls += 1
        return orig_hash(plain_password)

    monkeypatch.setattr("app.api.routes.auth.register_user", _spy_reg)
    monkeypatch.setattr("app.services.auth_service.hash_password", _spy_hash)

    application, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=fake_limiter)
    with _enter_app_with_fake_limiter(application, fake_limiter) as client:
        for i in range(5):
            resp = client.post(
                "/api/auth/register",
                json={
                    "full_name": f"Owner {i}",
                    "store_name": f"Store {i}",
                    "email": f"reguser-{i}@example.com",
                    "password": "strongpassword123",
                },
            )
            assert resp.status_code == 201
            client.cookies.clear()

        assert reg_calls == 5
        assert hash_calls == 5

        blocked = client.post(
            "/api/auth/register",
            json={
                "full_name": "Owner 5",
                "store_name": "Store 5",
                "email": "reguser-5@example.com",
                "password": "strongpassword123",
            },
        )
        assert blocked.status_code == 429
        assert int(blocked.headers["retry-after"]) == 123
        assert blocked.json()["detail"] == "Too many attempts. Please try again later."
        assert reg_calls == 5
        assert hash_calls == 5
        assert db_session.scalar(select(User).where(User.email == "reguser-5@example.com")) is None


def test_account_ip_failure_limit_unknown_email_parity_and_success_release(
    db_session: Session,
    monkeypatch,
) -> None:
    fake_limiter = _FakeRateLimiter()
    _create_user_in_session(db_session, email="victim@example.com", password="correct-password-123")

    verify_calls = 0
    dummy_calls = 0
    orig_verify = auth_service.verify_password
    orig_dummy = auth_service.verify_dummy_password

    def _spy_verify(plain: str, hashed: str) -> bool:
        nonlocal verify_calls
        verify_calls += 1
        return orig_verify(plain, hashed)

    def _spy_dummy(plain: str) -> None:
        nonlocal dummy_calls
        dummy_calls += 1
        return orig_dummy(plain)

    monkeypatch.setattr("app.services.auth_service.verify_password", _spy_verify)
    monkeypatch.setattr("app.services.auth_service.verify_dummy_password", _spy_dummy)

    application, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=fake_limiter)
    with _enter_app_with_fake_limiter(application, fake_limiter) as client:
        # 4 failed attempts for existing account.
        for _ in range(4):
            bad = client.post(
                "/api/auth/login",
                json={"email": "victim@example.com", "password": "wrong-password"},
            )
            assert bad.status_code == 401
        assert verify_calls == 4
        assert len(fake_limiter.finalize_calls) == 4
        assert all(call.succeeded is False for call in fake_limiter.finalize_calls)

        # Successful login on 5th slot releases reservation WITHOUT increasing failure count.
        good = client.post(
            "/api/auth/login",
            json={"email": "Victim@Example.com", "password": "correct-password-123"},
        )
        assert good.status_code == 200
        assert "access_token" in good.cookies
        assert len(fake_limiter.finalize_calls) == 5
        assert fake_limiter.finalize_calls[-1].succeeded is True
        assert fake_limiter.failures[("victim@example.com", "203.0.113.10")] == 4
        assert fake_limiter.active_reservations == {}

        # 5th failed attempt consumes the last slot -> 401, then 6th triggers 429 before Argon2.
        fifth_fail = client.post(
            "/api/auth/login",
            json={"email": "victim@example.com", "password": "wrong-password"},
        )
        assert fifth_fail.status_code == 401
        assert verify_calls == 6

        sixth_blocked = client.post(
            "/api/auth/login",
            json={"email": "victim@example.com", "password": "correct-password-123"},
        )
        assert sixth_blocked.status_code == 429
        assert int(sixth_blocked.headers["retry-after"]) == 300
        assert verify_calls == 6  # Argon2 did NOT run

        # Unknown email produces identical 401 x5 -> 429 behavior without revealing account non-existence.
        for _ in range(5):
            unknown_resp = client.post(
                "/api/auth/login",
                json={"email": "missing@example.com", "password": "wrong-password"},
            )
            assert unknown_resp.status_code == 401
            assert unknown_resp.json() == fifth_fail.json()
        assert dummy_calls == 5

        unknown_blocked = client.post(
            "/api/auth/login",
            json={"email": "missing@example.com", "password": "wrong-password"},
        )
        assert unknown_blocked.status_code == 429
        assert unknown_blocked.json() == sixth_blocked.json()
        assert int(unknown_blocked.headers["retry-after"]) == 300
        assert dummy_calls == 5


# ---------------------------------------------------------------------------
# Exception, cancellation, and cleanup safety
# ---------------------------------------------------------------------------


def test_db_and_unexpected_exceptions_release_reservation_without_penalty(
    db_session: Session,
    monkeypatch,
) -> None:
    fake_limiter = _FakeRateLimiter()

    def _db_boom(*_args, **_kwargs):
        raise SQLAlchemyError("simulated postgres outage")

    monkeypatch.setattr("app.api.routes.auth.authenticate_user", _db_boom)
    application, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=fake_limiter)

    with _enter_app_with_fake_limiter(
        application,
        fake_limiter,
        raise_server_exceptions=False,
    ) as no_raise_client:
        resp = no_raise_client.post(
            "/api/auth/login",
            json={"email": "dbdown@example.com", "password": "password123"},
        )
        assert resp.status_code == 500

        assert len(fake_limiter.finalize_calls) == 1
        assert fake_limiter.finalize_calls[0].succeeded is True
        assert fake_limiter.failures.get(("dbdown@example.com", "203.0.113.10"), 0) == 0
        assert fake_limiter.active_reservations == {}

        # Unexpected non-DB RuntimeError also releases cleanly with succeeded=True.
        monkeypatch.setattr(
            "app.api.routes.auth.authenticate_user",
            lambda *_a, **_kw: (_ for _ in ()).throw(RuntimeError("unexpected auth failure")),
        )
        resp2 = no_raise_client.post(
            "/api/auth/login",
            json={"email": "dbdown@example.com", "password": "password123"},
        )
        assert resp2.status_code == 500

        assert len(fake_limiter.finalize_calls) == 2
        assert fake_limiter.finalize_calls[1].succeeded is True
        assert fake_limiter.failures.get(("dbdown@example.com", "203.0.113.10"), 0) == 0


def test_cancellation_waits_for_worker_completion_before_releasing_reservation(
    db_session: Session,
    monkeypatch,
) -> None:
    fake_limiter = _FakeRateLimiter()
    worker_entered = threading.Event()
    release_worker = threading.Event()
    worker_finished = threading.Event()

    def _blocking_authenticate(db, *, email: str, password: str):
        worker_entered.set()
        release_worker.wait(timeout=5.0)
        worker_finished.set()
        return None  # Failed credentials finished in worker before cancellation exits.

    monkeypatch.setattr("app.api.routes.auth.authenticate_user", _blocking_authenticate)
    monkeypatch.setattr("app.main.create_redis_client", lambda _s: _DummyRedisClient())
    application = create_app(_make_rate_limited_settings())
    application.dependency_overrides[get_db] = lambda: (yield db_session)

    async def _scenario() -> None:
        async with application.router.lifespan_context(application):
            application.state.rate_limiter = fake_limiter
            transport = httpx.ASGITransport(app=application, client=("203.0.113.77", 50000))
            async with httpx.AsyncClient(
                transport=transport,
                base_url="https://api.bizledger.example",
            ) as async_client:
                req_task = asyncio.create_task(
                    async_client.post(
                        "/api/auth/login",
                        json={"email": "cancel@example.com", "password": "wrong-password"},
                    )
                )

                # Wait until the worker thread is actively inside authenticate_user.
                for _ in range(100):
                    if worker_entered.is_set():
                        break
                    await asyncio.sleep(0.01)
                assert worker_entered.is_set()
                assert len(fake_limiter.active_reservations) == 1

                # Cancel the ASGI task while the worker is still running.
                req_task.cancel()
                await asyncio.sleep(0.05)

                # Crucial invariant: reservation must NOT be released while worker is still executing!
                assert not worker_finished.is_set()
                assert len(fake_limiter.finalize_calls) == 0
                assert len(fake_limiter.active_reservations) == 1

                # Allow worker to finish; route must finalize once AFTER worker completes and propagate cancel.
                release_worker.set()
                with pytest.raises(asyncio.CancelledError):
                    await req_task

                assert worker_finished.is_set()
                assert len(fake_limiter.finalize_calls) == 1
                assert fake_limiter.finalize_calls[0].succeeded is False
                assert fake_limiter.active_reservations == {}

    asyncio.run(_scenario())


def test_cleanup_failure_during_error_unwinding_logs_safely_without_masking_original_error(
    db_session: Session,
    monkeypatch,
    caplog,
) -> None:
    monkeypatch.setattr(logging.getLogger("app.api.routes.auth"), "disabled", False)
    caplog.set_level(logging.WARNING, logger="app.api.routes.auth")

    fake_limiter = _FakeRateLimiter(
        finalize_error=RedisUnavailableError("redis://:super-secret@redis.internal:6379/0 finalize failed")
    )
    monkeypatch.setattr(
        "app.api.routes.auth.authenticate_user",
        lambda *_a, **_kw: (_ for _ in ()).throw(RuntimeError("original db runtime error")),
    )
    application, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=fake_limiter)

    with TestClient(
        application,
        base_url="https://api.bizledger.example",
        client=("203.0.113.10", 50000),
    ) as client:
        application.state.rate_limiter = fake_limiter
        with pytest.raises(RuntimeError, match="original db runtime error"):
            client.post(
                "/api/auth/login",
                json={"email": "secretuser@example.com", "password": "MySecretPassword!"},
            )

    assert len(fake_limiter.finalize_calls) == 1
    assert any("RedisUnavailableError" in rec.getMessage() for rec in caplog.records)
    log_text = "\n".join(rec.getMessage() for rec in caplog.records)
    for sensitive in ("secretuser@example.com", "MySecretPassword!", "203.0.113.10", "super-secret", "redis://"):
        assert sensitive not in log_text


# ---------------------------------------------------------------------------
# Infrastructure 503 failure modes & secrecy
# ---------------------------------------------------------------------------


def test_redis_unavailable_and_finalize_failures_return_safe_503_without_cookies(
    db_session: Session,
    monkeypatch,
    caplog,
) -> None:
    monkeypatch.setattr(logging.getLogger("app.api.routes.auth"), "disabled", False)
    caplog.set_level(logging.WARNING, logger="app.api.routes.auth")

    _create_user_in_session(db_session, email="good@example.com", password="correct-password-123")
    argon2_calls = 0
    orig_verify = auth_service.verify_password
    orig_hash = auth_service.hash_password

    def _spy_verify(p, h):
        nonlocal argon2_calls
        argon2_calls += 1
        return orig_verify(p, h)

    def _spy_hash(p):
        nonlocal argon2_calls
        argon2_calls += 1
        return orig_hash(p)

    monkeypatch.setattr("app.services.auth_service.verify_password", _spy_verify)
    monkeypatch.setattr("app.services.auth_service.hash_password", _spy_hash)

    secret_err = RedisUnavailableError("redis://:top-secret-pw@redis.prod:6379/0 timed out")

    # 1) Unavailable on login IP check -> 503, 0 Argon2 calls
    lim_ip_down = _FakeRateLimiter(login_ip_error=secret_err)
    app1, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=lim_ip_down)
    with _enter_app_with_fake_limiter(app1, lim_ip_down) as client:
        r1 = client.post("/api/auth/login", json={"email": "good@example.com", "password": "correct-password-123"})
        assert r1.status_code == 503
        assert r1.json()["detail"] == "Authentication service is temporarily unavailable. Please try again later."
        assert "access_token" not in r1.cookies
        assert argon2_calls == 0

    # 2) Unavailable on reserve -> 503, 0 Argon2 calls
    lim_resv_down = _FakeRateLimiter(reserve_error=secret_err)
    app2, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=lim_resv_down)
    with _enter_app_with_fake_limiter(app2, lim_resv_down) as client:
        r2 = client.post("/api/auth/login", json={"email": "good@example.com", "password": "correct-password-123"})
        assert r2.status_code == 503
        assert "access_token" not in r2.cookies
        assert argon2_calls == 0

    # 3) Unavailable on finalize -> 503, NO auth cookies set even for valid credentials, only 1 finalize attempt
    lim_fin_down = _FakeRateLimiter(finalize_error=secret_err)
    app3, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=lim_fin_down)
    with _enter_app_with_fake_limiter(app3, lim_fin_down) as client:
        r3 = client.post("/api/auth/login", json={"email": "good@example.com", "password": "correct-password-123"})
        assert r3.status_code == 503
        assert r3.headers.get_list("set-cookie") == []
        assert len(lim_fin_down.finalize_calls) == 1

    # 4) InvalidReservationError on normal finalize -> 503, NO cookies set
    lim_fin_invalid = _FakeRateLimiter(
        finalize_error=InvalidReservationError("expired", reason="expired")
    )
    app4, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=lim_fin_invalid)
    with _enter_app_with_fake_limiter(app4, lim_fin_invalid) as client:
        r4 = client.post("/api/auth/login", json={"email": "good@example.com", "password": "correct-password-123"})
        assert r4.status_code == 503
        assert r4.headers.get_list("set-cookie") == []
        assert len(lim_fin_invalid.finalize_calls) == 1

    # 5) Unavailable on register IP check -> 503, NO user created, 0 hash calls
    before_hash = argon2_calls
    lim_reg_down = _FakeRateLimiter(register_ip_error=secret_err)
    app5, _ = _attach_fake_app(db_session, monkeypatch=monkeypatch, fake_limiter=lim_reg_down)
    with _enter_app_with_fake_limiter(app5, lim_reg_down) as client:
        r5 = client.post(
            "/api/auth/register",
            json={
                "full_name": "Blocked Reg",
                "store_name": "Blocked Store",
                "email": "blocked-reg@example.com",
                "password": "password123",
            },
        )
        assert r5.status_code == 503
        assert r5.headers.get_list("set-cookie") == []
        assert argon2_calls == before_hash
        assert db_session.scalar(select(User).where(User.email == "blocked-reg@example.com")) is None

    for resp in (r1, r2, r3, r4, r5):
        assert "top-secret-pw" not in resp.text
        assert "redis://" not in resp.text


def test_missing_limiter_or_invalid_client_ip_when_enabled_returns_503(
    db_session: Session,
    monkeypatch,
) -> None:
    monkeypatch.setattr("app.main.create_redis_client", lambda _s: _DummyRedisClient())
    application = create_app(_make_rate_limited_settings())
    application.dependency_overrides[get_db] = lambda: (yield db_session)

    # 1) Missing limiter when rate_limit_enabled=True (e.g., lifespan bypassed) -> 503
    no_lifespan_client = TestClient(
        application,
        base_url="https://api.bizledger.example",
        client=("203.0.113.10", 50000),
    )
    login_missing = no_lifespan_client.post(
        "/api/auth/login",
        json={"email": "x@example.com", "password": "password123"},
    )
    assert login_missing.status_code == 503
    reg_missing = no_lifespan_client.post(
        "/api/auth/register",
        json={
            "full_name": "A",
            "store_name": "B",
            "email": "x@example.com",
            "password": "password123",
        },
    )
    assert reg_missing.status_code == 503

    # 2) Enabled limiter + default non-IP Starlette client ("testclient") -> 503 fail closed
    with TestClient(application, base_url="https://api.bizledger.example") as bad_ip_client:
        login_bad_ip = bad_ip_client.post(
            "/api/auth/login",
            json={"email": "x@example.com", "password": "password123"},
        )
        assert login_bad_ip.status_code == 503
        reg_bad_ip = bad_ip_client.post(
            "/api/auth/register",
            json={
                "full_name": "A",
                "store_name": "B",
                "email": "x@example.com",
                "password": "password123",
            },
        )
        assert reg_bad_ip.status_code == 503


# ---------------------------------------------------------------------------
# Proxy trust boundary behavior
# ---------------------------------------------------------------------------


def test_proxy_trust_boundary_controls_rate_limit_client_identity(
    db_session: Session,
    monkeypatch,
) -> None:
    # Untrusted peer sending spoofed X-Forwarded-For must NOT bypass or shift IP buckets.
    untrusted_limiter = _FakeRateLimiter()
    app_untrusted, _ = _attach_fake_app(
        db_session,
        monkeypatch=monkeypatch,
        fake_limiter=untrusted_limiter,
        trusted_proxies=["10.0.0.10"],
    )
    with _enter_app_with_fake_limiter(
        app_untrusted,
        untrusted_limiter,
        client=("198.51.100.99", 50000),
    ) as client:
        for i in range(15):
            r = client.post(
                "/api/auth/login",
                headers={"X-Forwarded-For": f"192.0.2.{i + 1}"},
                json={"email": f"spoof-{i}@example.com", "password": "wrong"},
            )
            assert r.status_code == 401
        # Spoofed header had no effect: 16th attempt from same untrusted peer hits 429.
        blocked = client.post(
            "/api/auth/login",
            headers={"X-Forwarded-For": "192.0.2.250"},
            json={"email": "spoof-15@example.com", "password": "wrong"},
        )
        assert blocked.status_code == 429
        assert list(untrusted_limiter.login_ip_counts.keys()) == ["198.51.100.99"]

    # Trusted proxy forwarding X-Forwarded-For uses the validated client IP cleanly.
    trusted_limiter = _FakeRateLimiter()
    app_trusted, _ = _attach_fake_app(
        db_session,
        monkeypatch=monkeypatch,
        fake_limiter=trusted_limiter,
        trusted_proxies=["10.0.0.10"],
    )
    with _enter_app_with_fake_limiter(
        app_trusted,
        trusted_limiter,
        client=("10.0.0.10", 50000),
    ) as client:
        for i in range(15):
            r = client.post(
                "/api/auth/login",
                headers={"X-Forwarded-For": "192.0.2.50"},
                json={"email": f"client-a-{i}@example.com", "password": "wrong"},
            )
            assert r.status_code == 401

        blocked_a = client.post(
            "/api/auth/login",
            headers={"X-Forwarded-For": "192.0.2.50"},
            json={"email": "client-a-15@example.com", "password": "wrong"},
        )
        assert blocked_a.status_code == 429

        # Distinct forwarded client behind same trusted proxy still has its own clean budget.
        allowed_b = client.post(
            "/api/auth/login",
            headers={"X-Forwarded-For": "192.0.2.51"},
            json={"email": "client-b@example.com", "password": "wrong"},
        )
        assert allowed_b.status_code == 401
        assert sorted(trusted_limiter.login_ip_counts.keys()) == ["192.0.2.50", "192.0.2.51"]


# ---------------------------------------------------------------------------
# End-to-end concurrent ASGI login test with isolated Redis + PostgreSQL
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not TEST_REDIS_URL,
    reason="TEST_REDIS_URL is not configured for isolated Redis integration tests.",
)
def test_concurrent_login_attempts_enforce_atomic_reservation_before_argon2(
    test_session_factory: sessionmaker[Session],
    monkeypatch,
) -> None:
    from redis.asyncio import Redis

    assert TEST_REDIS_URL is not None
    target_email = "concurrent-stage4@example.com"
    client_ip = "203.0.113.200"

    # Seed user in a committed test session and clean up in finally.
    seed_db = test_session_factory()
    try:
        seed_db.execute(delete(User).where(User.email == target_email))
        seed_db.commit()
        _create_user_in_session(seed_db, email=target_email, password="real-password-123")
    finally:
        seed_db.close()

    auth_calls = 0
    auth_lock = threading.Lock()
    orig_authenticate = auth_service.authenticate_user

    def _spy_authenticate(db: Session, *, email: str, password: str):
        nonlocal auth_calls
        with auth_lock:
            auth_calls += 1
        return orig_authenticate(db, email=email, password=password)

    monkeypatch.setattr("app.api.routes.auth.authenticate_user", _spy_authenticate)

    settings = _make_rate_limited_settings(
        env="development",
        redis_url=TEST_REDIS_URL,
        login_ip_limit=30,
        login_account_ip_failure_limit=5,
    )
    application = create_app(settings)

    def _per_request_db() -> Generator[Session, None, None]:
        db = test_session_factory()
        try:
            yield db
        finally:
            db.close()

    application.dependency_overrides[get_db] = _per_request_db

    async def _scenario() -> None:
        flush_client = Redis.from_url(TEST_REDIS_URL, decode_responses=False)
        try:
            await flush_client.flushdb()
            async with application.router.lifespan_context(application):
                assert isinstance(application.state.rate_limiter, RedisRateLimiter)
                transport = httpx.ASGITransport(app=application, client=(client_ip, 50000))
                async with httpx.AsyncClient(
                    transport=transport,
                    base_url="http://localhost",
                ) as async_client:
                    responses = await asyncio.gather(
                        *[
                            async_client.post(
                                "/api/auth/login",
                                json={"email": target_email, "password": "wrong-password"},
                            )
                            for _ in range(10)
                        ]
                    )

                statuses = [r.status_code for r in responses]
                assert statuses.count(401) == 5
                assert statuses.count(429) == 5
                assert auth_calls == 5
                for resp in responses:
                    if resp.status_code == 429:
                        assert int(resp.headers["retry-after"]) >= 1
        finally:
            await flush_client.flushdb()
            await flush_client.aclose()

    try:
        asyncio.run(_scenario())
    finally:
        cleanup_db = test_session_factory()
        try:
            cleanup_db.execute(delete(User).where(User.email == target_email))
            cleanup_db.commit()
        finally:
            cleanup_db.close()

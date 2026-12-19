"""Unit tests for FastAPI lifespan Redis client and rate-limiter lifecycle."""

from __future__ import annotations

import asyncio
import logging

from fastapi.testclient import TestClient
import pytest

from app.core.config import Settings
from app.core.database import get_db
from app.core.rate_limiter import RateLimitConfigError, RedisRateLimiter
from app.main import create_app


class _FakeRedis:
    """In-memory async Redis double tracking script registration and cleanup."""

    def __init__(self, *, close_error: Exception | None = None) -> None:
        self.registered_scripts: list[str] = []
        self.aclose_calls = 0
        self._close_error = close_error

    def register_script(self, script: str):
        self.registered_scripts.append(script)

        async def _noop(*, keys, args):
            return [1, 1, 0]

        return _noop

    async def aclose(self) -> None:
        self.aclose_calls += 1
        if self._close_error is not None:
            raise self._close_error


def _make_dev_settings(**overrides) -> Settings:
    params = {
        "_env_file": None,
        "ENV": "development",
    }
    params.update(overrides)
    return Settings(**params)


def _make_prod_settings(**overrides) -> Settings:
    params = {
        "_env_file": None,
        "ENV": "production",
        "DATABASE_URL": "postgresql+psycopg://app:prod-pass@db.bizledger.internal:5432/bizledger",
        "JWT_SECRET_KEY": "prod-secret-key-with-at-least-thirty-two-characters",
        "CORS_ORIGINS": ["https://app.bizledger.example"],
        "ALLOWED_HOSTS": ["api.bizledger.example"],
        "TRUSTED_PROXIES": ["10.0.0.10"],
        "RATE_LIMIT_ENABLED": True,
        "REDIS_URL": "rediss://redisuser:prod-redis-pass@redis.bizledger.internal:6379/0",
        "RATE_LIMIT_HMAC_SECRET": "prod-hmac-secret-key-with-at-least-thirty-two-chars",
    }
    params.update(overrides)
    return Settings(**params)


def _override_healthy_db(application) -> None:
    class _HealthySession:
        def execute(self, _stmt):
            return 1

    def _get_healthy():
        yield _HealthySession()

    application.dependency_overrides[get_db] = _get_healthy


def test_lifespan_disabled_does_not_create_redis_or_limiter(monkeypatch) -> None:
    create_calls = 0
    limiter_calls = 0

    def _unexpected_create_client(_settings):
        nonlocal create_calls
        create_calls += 1
        return _FakeRedis()

    orig_from_settings = RedisRateLimiter.from_settings

    def _spy_from_settings(*args, **kwargs):
        nonlocal limiter_calls
        limiter_calls += 1
        return orig_from_settings(*args, **kwargs)

    monkeypatch.setattr("app.main.create_redis_client", _unexpected_create_client)
    monkeypatch.setattr(RedisRateLimiter, "from_settings", classmethod(lambda cls, *a, **kw: _spy_from_settings(*a, **kw)))

    application = create_app(_make_dev_settings(RATE_LIMIT_ENABLED=False))
    _override_healthy_db(application)
    assert application.state.redis_client is None
    assert application.state.rate_limiter is None

    with TestClient(application) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        assert application.state.redis_client is None
        assert application.state.rate_limiter is None

    assert create_calls == 0
    assert limiter_calls == 0
    assert application.state.redis_client is None
    assert application.state.rate_limiter is None


def test_lifespan_enabled_creates_single_client_and_cleans_up_on_shutdown(monkeypatch) -> None:
    fake_redis = _FakeRedis()
    create_calls: list[Settings] = []

    def _fake_create_client(settings: Settings):
        create_calls.append(settings)
        return fake_redis

    monkeypatch.setattr("app.main.create_redis_client", _fake_create_client)

    prod_settings = _make_prod_settings()
    application = create_app(prod_settings)
    _override_healthy_db(application)

    assert application.state.redis_client is None
    assert application.state.rate_limiter is None

    with TestClient(application, base_url="https://api.bizledger.example") as client:
        assert len(create_calls) == 1
        assert create_calls[0] is prod_settings
        assert application.state.redis_client is fake_redis
        limiter = application.state.rate_limiter
        assert isinstance(limiter, RedisRateLimiter)
        assert limiter._redis is fake_redis
        assert len(fake_redis.registered_scripts) == 3
        assert fake_redis.aclose_calls == 0

        resp1 = client.get("/api/health")
        resp2 = client.get("/api/health")
        assert resp1.status_code == 200
        assert resp2.status_code == 200
        assert application.state.rate_limiter is limiter
        assert application.state.redis_client is fake_redis

    assert fake_redis.aclose_calls == 1
    assert application.state.redis_client is None
    assert application.state.rate_limiter is None


def test_lifespan_exception_during_execution_closes_client_once_and_resets_state(monkeypatch) -> None:
    fake_redis = _FakeRedis()
    monkeypatch.setattr("app.main.create_redis_client", lambda _settings: fake_redis)

    application = create_app(_make_prod_settings())

    async def _run() -> None:
        with pytest.raises(RuntimeError, match="application boom"):
            async with application.router.lifespan_context(application):
                assert application.state.redis_client is fake_redis
                assert isinstance(application.state.rate_limiter, RedisRateLimiter)
                raise RuntimeError("application boom")

    asyncio.run(_run())
    assert fake_redis.aclose_calls == 1
    assert application.state.redis_client is None
    assert application.state.rate_limiter is None


def test_lifespan_partial_startup_failure_cleans_up_created_client(monkeypatch) -> None:
    fake_redis = _FakeRedis()
    monkeypatch.setattr("app.main.create_redis_client", lambda _settings: fake_redis)

    def _fail_from_settings(cls, _settings, *, redis_client=None):
        raise RateLimitConfigError("RATE_LIMIT_HMAC_SECRET must be configured.")

    monkeypatch.setattr(RedisRateLimiter, "from_settings", classmethod(_fail_from_settings))

    application = create_app(_make_prod_settings())

    async def _run() -> None:
        with pytest.raises(RateLimitConfigError, match="RATE_LIMIT_HMAC_SECRET"):
            async with application.router.lifespan_context(application):
                pytest.fail("Lifespan should not yield when limiter initialization fails.")

    asyncio.run(_run())
    assert fake_redis.aclose_calls == 1
    assert application.state.redis_client is None
    assert application.state.rate_limiter is None


def test_lifespan_cleanup_exception_does_not_mask_original_errors(monkeypatch, caplog) -> None:
    # Alembic's session-scoped env.py fileConfig() defaults to disable_existing_loggers=True.
    monkeypatch.setattr(logging.getLogger("app.main"), "disabled", False)
    caplog.set_level(logging.WARNING, logger="app.main")

    # 1) Partial startup failure with failing aclose(): original RateLimitConfigError wins.
    failing_close_startup = _FakeRedis(
        close_error=RuntimeError("redis://:prod-redis-pass@redis.internal:6379/0 startup close boom")
    )
    monkeypatch.setattr("app.main.create_redis_client", lambda _settings: failing_close_startup)

    def _fail_from_settings(cls, _settings, *, redis_client=None):
        raise RateLimitConfigError("original startup failure")

    with monkeypatch.context() as sub_patch:
        sub_patch.setattr(
            RedisRateLimiter,
            "from_settings",
            classmethod(_fail_from_settings),
        )

        app_startup = create_app(_make_prod_settings())

        async def _run_startup_failure() -> None:
            with pytest.raises(RateLimitConfigError, match="original startup failure"):
                async with app_startup.router.lifespan_context(app_startup):
                    pass

        asyncio.run(_run_startup_failure())
    assert failing_close_startup.aclose_calls == 1
    assert app_startup.state.redis_client is None
    assert app_startup.state.rate_limiter is None

    # 2) Runtime exception with failing aclose(): original ValueError wins.
    failing_close_runtime = _FakeRedis(
        close_error=RuntimeError("redis://:prod-redis-pass@redis.internal:6379/0 runtime close boom")
    )
    monkeypatch.setattr("app.main.create_redis_client", lambda _settings: failing_close_runtime)

    app_runtime = create_app(_make_prod_settings())

    async def _run_runtime_failure() -> None:
        with pytest.raises(ValueError, match="original runtime failure"):
            async with app_runtime.router.lifespan_context(app_runtime):
                raise ValueError("original runtime failure")

    asyncio.run(_run_runtime_failure())
    assert failing_close_runtime.aclose_calls == 1
    assert app_runtime.state.redis_client is None
    assert app_runtime.state.rate_limiter is None

    # Verify safe warning logs contain exception class only and never leak URLs or secrets.
    warning_messages = [rec.getMessage() for rec in caplog.records if rec.levelno == logging.WARNING]
    assert len(warning_messages) == 2
    for message in warning_messages:
        assert "RuntimeError" in message
        assert "prod-redis-pass" not in message
        assert "redis://" not in message
        assert "redis.internal" not in message


def test_lifespan_normal_shutdown_cleanup_exception_propagates_and_resets_state(monkeypatch) -> None:
    fake_redis = _FakeRedis(close_error=RuntimeError("normal shutdown close boom"))
    monkeypatch.setattr("app.main.create_redis_client", lambda _settings: fake_redis)

    application = create_app(_make_prod_settings())

    async def _run() -> None:
        with pytest.raises(RuntimeError, match="normal shutdown close boom"):
            async with application.router.lifespan_context(application):
                assert application.state.redis_client is fake_redis
                assert isinstance(application.state.rate_limiter, RedisRateLimiter)

    asyncio.run(_run())
    assert fake_redis.aclose_calls == 1
    assert application.state.redis_client is None
    assert application.state.rate_limiter is None


def test_lifespan_non_prod_enabled_without_redis_url_fails_closed() -> None:
    application = create_app(_make_dev_settings(RATE_LIMIT_ENABLED=True, REDIS_URL=None))

    async def _run() -> None:
        with pytest.raises(RateLimitConfigError, match="REDIS_URL"):
            async with application.router.lifespan_context(application):
                pass

    asyncio.run(_run())
    assert application.state.redis_client is None
    assert application.state.rate_limiter is None


def test_lifespan_preserves_middleware_stack_and_docs_behavior(monkeypatch) -> None:
    fake_redis = _FakeRedis()
    monkeypatch.setattr("app.main.create_redis_client", lambda _settings: fake_redis)

    prod_app = create_app(_make_prod_settings())
    _override_healthy_db(prod_app)

    stack = prod_app.build_middleware_stack()
    names: list[str] = []
    current = stack
    while current is not None:
        names.append(type(current).__name__)
        current = getattr(current, "app", None)

    assert names.index("ProxyHeadersMiddleware") < names.index("SecurityHeadersMiddleware")
    assert names.index("SecurityHeadersMiddleware") < names.index("ServerErrorMiddleware")
    assert names.index("ServerErrorMiddleware") < names.index("TrustedHostMiddleware")
    assert names.index("TrustedHostMiddleware") < names.index("CORSMiddleware")

    with TestClient(prod_app, base_url="https://api.bizledger.example") as prod_client:
        health_resp = prod_client.get("/api/health")
        assert health_resp.status_code == 200
        assert health_resp.headers["x-content-type-options"] == "nosniff"
        assert health_resp.headers["x-frame-options"] == "DENY"
        assert health_resp.headers["strict-transport-security"] == "max-age=31536000"
        assert prod_client.get("/docs").status_code == 404
        assert prod_client.get("/openapi.json").status_code == 404

    assert fake_redis.aclose_calls == 1

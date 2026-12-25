import asyncio

from fastapi import Response
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import get_db
from app.main import create_app


def _make_prod_settings(**overrides) -> Settings:
    params = {
        "_env_file": None,
        "ENV": "production",
        "DATABASE_URL": "postgresql+psycopg://app:prod-pass@db.bizledger.internal:5432/bizledger",
        "JWT_SECRET_KEY": "prod-secret-key-with-at-least-thirty-two-characters",
        "CORS_ORIGINS": ["https://app.bizledger.example"],
        "ALLOWED_HOSTS": ["api.bizledger.example"],
        "TRUSTED_PROXIES": [],
        "RATE_LIMIT_ENABLED": True,
        "REDIS_URL": "rediss://redisuser:prod-redis-pass@redis.bizledger.internal:6379/0",
        "RATE_LIMIT_HMAC_SECRET": "prod-hmac-secret-key-with-at-least-thirty-two-chars",
    }
    params.update(overrides)
    return Settings(**params)


def _make_dev_settings(**overrides) -> Settings:
    params = {
        "_env_file": None,
        "ENV": "development",
    }
    params.update(overrides)
    return Settings(**params)


def _override_healthy_db(app) -> None:
    class _HealthySession:
        def execute(self, _stmt):
            return 1

    def _get_healthy():
        yield _HealthySession()

    app.dependency_overrides[get_db] = _get_healthy


async def _call_asgi(
    app,
    *,
    method: str = "GET",
    path: str = "/api/health",
    scheme: str = "http",
    client_ip: str = "203.0.113.50",
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    raw_headers = [
        (k.lower().encode("latin-1"), v.encode("latin-1"))
        for k, v in (headers or {}).items()
    ]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": scheme,
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": raw_headers,
        "client": (client_ip, 50000),
        "server": ("api.bizledger.example", 443 if scheme == "https" else 80),
    }

    status_code = 0
    response_headers: dict[str, str] = {}
    body = bytearray()

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        nonlocal status_code, response_headers
        if message["type"] == "http.response.start":
            status_code = message["status"]
            response_headers = {
                k.decode("latin-1").lower(): v.decode("latin-1")
                for k, v in message.get("headers", [])
            }
        elif message["type"] == "http.response.body":
            body.extend(message.get("body", b""))

    await app(scope, receive, send)
    return status_code, response_headers, bytes(body)


def test_middleware_execution_order_wraps_server_error_middleware() -> None:
    prod_app = create_app(_make_prod_settings(TRUSTED_PROXIES=["10.0.0.10"]))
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


def test_trusted_host_allows_configured_and_rejects_spoofed_or_malformed_hosts(
    db_session: Session,
) -> None:
    prod_app = create_app(
        _make_prod_settings(
            ALLOWED_HOSTS=["api.bizledger.example", "[2001:0db8::1]"]
        )
    )
    prod_app.dependency_overrides[get_db] = lambda: db_session

    with TestClient(prod_app, base_url="https://api.bizledger.example") as test_client:
        ok_resp = test_client.get("/api/health")
        assert ok_resp.status_code == 200

        # Valid host with explicit port is accepted without www redirect
        port_resp = test_client.get("/api/health", headers={"Host": "api.bizledger.example:8443"})
        assert port_resp.status_code == 200

        # Canonicalized bracketed IPv6 Host header with port is accepted
        ipv6_resp = test_client.get("/api/health", headers={"Host": "[2001:db8::1]:8443"})
        assert ipv6_resp.status_code == 200

        # Default TestClient host 'testserver' is NOT in production ALLOWED_HOSTS
        disallowed = test_client.get("/api/health", headers={"Host": "testserver"})
        assert disallowed.status_code == 400
        assert disallowed.headers["x-content-type-options"] == "nosniff"
        assert disallowed.headers["x-frame-options"] == "DENY"

        for bad_host in (
            "evil.example.com",
            "api.bizledger.example:abc",
            "api.bizledger.example@evil.com",
        ):
            bad_resp = test_client.get("/api/health", headers={"Host": bad_host})
            assert bad_resp.status_code == 400
            assert bad_resp.headers["x-content-type-options"] == "nosniff"
            assert "default-src 'none'" in bad_resp.headers["content-security-policy"]

    # Missing Host header is also rejected with 400 and security headers
    missing_status, missing_hdrs, _ = asyncio.run(
        _call_asgi(prod_app, scheme="https", headers={})
    )
    assert missing_status == 400
    assert missing_hdrs["x-content-type-options"] == "nosniff"
    assert missing_hdrs["x-frame-options"] == "DENY"
    assert missing_hdrs["strict-transport-security"] == "max-age=31536000"


def test_development_and_testing_host_compatibility() -> None:
    for env_name in ("development", "testing"):
        env_app = create_app(Settings(_env_file=None, ENV=env_name))
        _override_healthy_db(env_app)
        with TestClient(env_app) as test_client:
            assert test_client.get("/api/health").status_code == 200
            assert test_client.get("/api/health", headers={"Host": "localhost:8000"}).status_code == 200
            assert test_client.get("/api/health", headers={"Host": "127.0.0.1:8000"}).status_code == 200
            assert test_client.get("/api/health", headers={"Host": "[::1]:8000"}).status_code == 200
            assert test_client.get("/api/health", headers={"Host": "evil.example.com"}).status_code == 400


def test_security_headers_by_environment_and_scheme() -> None:
    dev_app = create_app(_make_dev_settings())
    _override_healthy_db(dev_app)
    with TestClient(dev_app, base_url="https://localhost") as dev_client:
        dev_resp = dev_client.get("/api/health")
        assert dev_resp.status_code == 200
        assert dev_resp.headers["x-content-type-options"] == "nosniff"
        assert dev_resp.headers["referrer-policy"] == "strict-origin-when-cross-origin"
        assert dev_resp.headers["x-frame-options"] == "DENY"
        assert "default-src 'none'" in dev_resp.headers["content-security-policy"]
        assert "strict-transport-security" not in dev_resp.headers

    prod_app = create_app(_make_prod_settings())
    _override_healthy_db(prod_app)

    # Plain HTTP in production must NOT emit HSTS
    with TestClient(prod_app, base_url="http://api.bizledger.example") as http_client:
        http_resp = http_client.get("/api/health")
        assert http_resp.status_code == 200
        assert "strict-transport-security" not in http_resp.headers

    # Verified HTTPS in production emits HSTS (without includeSubDomains) + strict security headers
    with TestClient(prod_app, base_url="https://api.bizledger.example") as https_client:
        https_resp = https_client.get("/api/health")
        assert https_resp.status_code == 200
        assert https_resp.headers["strict-transport-security"] == "max-age=31536000"
        assert "includeSubDomains" not in https_resp.headers["strict-transport-security"]
        assert https_resp.headers["x-content-type-options"] == "nosniff"
        assert https_resp.headers["referrer-policy"] == "strict-origin-when-cross-origin"
        assert https_resp.headers["x-frame-options"] == "DENY"
        assert https_resp.headers["content-security-policy"] == (
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        )


def test_unhandled_500_responses_still_receive_security_headers() -> None:
    prod_app = create_app(_make_prod_settings())

    @prod_app.get("/api/_boom")
    def _boom() -> dict[str, str]:
        raise RuntimeError("simulated unhandled exception")

    with TestClient(
        prod_app,
        base_url="https://api.bizledger.example",
        raise_server_exceptions=False,
    ) as https_client:
        resp = https_client.get("/api/_boom")
        assert resp.status_code == 500
        assert resp.headers["x-content-type-options"] == "nosniff"
        assert resp.headers["referrer-policy"] == "strict-origin-when-cross-origin"
        assert resp.headers["x-frame-options"] == "DENY"
        assert resp.headers["content-security-policy"] == (
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        )
        assert resp.headers["strict-transport-security"] == "max-age=31536000"

    with TestClient(
        prod_app,
        base_url="http://api.bizledger.example",
        raise_server_exceptions=False,
    ) as http_client:
        http_resp = http_client.get("/api/_boom")
        assert http_resp.status_code == 500
        assert http_resp.headers["x-content-type-options"] == "nosniff"
        assert "strict-transport-security" not in http_resp.headers


def test_security_headers_do_not_overwrite_existing_headers() -> None:
    prod_app = create_app(_make_prod_settings())

    @prod_app.get("/api/_custom-header-check")
    def _custom_header(response: Response) -> dict[str, str]:
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        return {"ok": "yes"}

    with TestClient(prod_app, base_url="https://api.bizledger.example") as test_client:
        resp = test_client.get("/api/_custom-header-check")
        assert resp.status_code == 200
        assert resp.headers["x-frame-options"] == "SAMEORIGIN"
        assert resp.headers["x-content-type-options"] == "nosniff"


def test_forwarded_headers_only_trusted_from_explicit_proxy_ips_and_cidrs() -> None:
    # 1. With TRUSTED_PROXIES=[], spoofed X-Forwarded-Proto: https is ignored
    no_proxy_app = create_app(_make_prod_settings(TRUSTED_PROXIES=[]))
    _override_healthy_db(no_proxy_app)
    status_no_proxy, hdrs_no_proxy, _ = asyncio.run(
        _call_asgi(
            no_proxy_app,
            scheme="http",
            client_ip="127.0.0.1",
            headers={"Host": "api.bizledger.example", "X-Forwarded-Proto": "https"},
        )
    )
    assert status_no_proxy == 200
    assert "strict-transport-security" not in hdrs_no_proxy

    # 2. With IPv4 + IPv6 CIDRs, trusted proxy peers upgrade scheme -> HSTS emitted,
    #    untrusted peers (even spoofing X-Forwarded-For with a trusted IP) are ignored,
    #    and malformed forwarded headers from a trusted peer fail safely without HSTS.
    proxy_app = create_app(
        _make_prod_settings(TRUSTED_PROXIES=["10.0.0.10", "2001:db8::/32"])
    )
    _override_healthy_db(proxy_app)

    status_untrusted, hdrs_untrusted, _ = asyncio.run(
        _call_asgi(
            proxy_app,
            scheme="http",
            client_ip="203.0.113.99",
            headers={
                "Host": "api.bizledger.example",
                "X-Forwarded-Proto": "https",
                "X-Forwarded-For": "10.0.0.10",
            },
        )
    )
    assert status_untrusted == 200
    assert "strict-transport-security" not in hdrs_untrusted

    status_trusted_v4, hdrs_trusted_v4, _ = asyncio.run(
        _call_asgi(
            proxy_app,
            scheme="http",
            client_ip="10.0.0.10",
            headers={
                "Host": "api.bizledger.example",
                "X-Forwarded-Proto": "https",
                "X-Forwarded-For": "198.51.100.7, 10.0.0.10",
            },
        )
    )
    assert status_trusted_v4 == 200
    assert hdrs_trusted_v4["strict-transport-security"] == "max-age=31536000"

    status_trusted_v6, hdrs_trusted_v6, _ = asyncio.run(
        _call_asgi(
            proxy_app,
            scheme="http",
            client_ip="2001:db8::42",
            headers={
                "Host": "api.bizledger.example",
                "X-Forwarded-Proto": "https",
                "X-Forwarded-For": "198.51.100.7, 2001:db8::42",
            },
        )
    )
    assert status_trusted_v6 == 200
    assert hdrs_trusted_v6["strict-transport-security"] == "max-age=31536000"

    status_malformed, hdrs_malformed, _ = asyncio.run(
        _call_asgi(
            proxy_app,
            scheme="http",
            client_ip="10.0.0.10",
            headers={
                "Host": "api.bizledger.example",
                "X-Forwarded-Proto": "javascript:alert(1)",
                "X-Forwarded-For": "[bad, not-an-ip",
            },
        )
    )
    assert status_malformed == 200
    assert "strict-transport-security" not in hdrs_malformed


def test_api_docs_availability_by_environment() -> None:
    for env_name in ("development", "testing"):
        env_app = create_app(Settings(_env_file=None, ENV=env_name))
        with TestClient(env_app) as test_client:
            docs = test_client.get("/docs")
            redoc = test_client.get("/redoc")
            openapi = test_client.get("/openapi.json")
            assert docs.status_code == 200
            assert redoc.status_code == 200
            assert openapi.status_code == 200
            # Swagger/ReDoc HTML should not be blocked by API default-src 'none' CSP
            assert "content-security-policy" not in docs.headers
            assert "content-security-policy" not in redoc.headers

    prod_app = create_app(_make_prod_settings())
    with TestClient(prod_app, base_url="https://api.bizledger.example") as prod_client:
        for path in ("/docs", "/redoc", "/openapi.json"):
            resp = prod_client.get(path)
            assert resp.status_code == 404
            assert resp.headers["x-content-type-options"] == "nosniff"
            assert resp.headers["strict-transport-security"] == "max-age=31536000"


def test_cors_preflight_and_host_middleware_interaction() -> None:
    prod_app = create_app(_make_prod_settings())
    _override_healthy_db(prod_app)
    with TestClient(prod_app, base_url="https://api.bizledger.example") as prod_client:
        preflight = prod_client.options(
            "/api/transactions",
            headers={
                "Origin": "https://app.bizledger.example",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Content-Type, X-CSRF-Token, Idempotency-Key",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers["access-control-allow-origin"] == "https://app.bizledger.example"
        assert preflight.headers["access-control-allow-credentials"] == "true"
        assert "idempotency-key" in preflight.headers["access-control-allow-headers"].lower()
        assert preflight.headers["strict-transport-security"] == "max-age=31536000"

        cors_resp = prod_client.get(
            "/api/health",
            headers={"Origin": "https://app.bizledger.example"},
        )
        assert "idempotency-replayed" in cors_resp.headers.get("access-control-expose-headers", "").lower()

        spoofed_preflight = prod_client.options(
            "/api/auth/login",
            headers={
                "Host": "evil.example.com",
                "Origin": "https://app.bizledger.example",
                "Access-Control-Request-Method": "POST",
            },
        )
        assert spoofed_preflight.status_code == 400
        assert "access-control-allow-origin" not in spoofed_preflight.headers
        assert spoofed_preflight.headers["x-frame-options"] == "DENY"

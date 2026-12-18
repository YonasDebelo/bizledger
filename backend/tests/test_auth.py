from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.testclient import TestClient
import jwt
from pydantic import BaseModel, ValidationError
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_current_user_for_mutation
from app.core.config import Settings, get_settings
from app.core.security import create_access_token
from app.main import app
from app.models.user import User


def _extract_set_cookie_headers(response) -> dict[str, str]:
    headers: dict[str, str] = {}
    for raw_header in response.headers.get_list("set-cookie"):
        name = raw_header.split("=", 1)[0].strip()
        headers[name] = raw_header
    return headers


def test_register_success_sets_cookies_and_hashes_with_argon2(
    client: TestClient,
    db_session: Session,
) -> None:
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": "Abebe Bikila",
            "store_name": "Addis Mart",
            "email": "Abebe@Example.com",
            "password": "strongpassword123",
        },
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["full_name"] == "Abebe Bikila"
    assert body["store_name"] == "Addis Mart"
    assert body["email"] == "abebe@example.com"
    assert "password" not in body
    assert "password_hash" not in body
    assert "access_token" not in body

    user = db_session.scalar(select(User).where(User.email == "abebe@example.com"))
    assert user is not None
    assert user.password_hash != "strongpassword123"
    assert user.password_hash.startswith("$argon2")

    cookie_headers = _extract_set_cookie_headers(resp)
    assert "access_token" in cookie_headers
    assert "csrf_token" in cookie_headers
    assert "HttpOnly" in cookie_headers["access_token"]
    assert "HttpOnly" not in cookie_headers["csrf_token"]
    assert "samesite=lax" in cookie_headers["access_token"].lower()
    assert "samesite=lax" in cookie_headers["csrf_token"].lower()


def test_register_duplicate_email_returns_409(client: TestClient) -> None:
    payload = {
        "full_name": "Sara Tesfaye",
        "store_name": "Bole Coffee",
        "email": "sara@example.com",
        "password": "password123",
    }
    first = client.post("/api/auth/register", json=payload)
    assert first.status_code == 201

    duplicate = client.post(
        "/api/auth/register",
        json={**payload, "email": "SARA@example.com"},
    )
    assert duplicate.status_code == 409
    assert "already exists" in duplicate.json()["detail"].lower()


def test_login_success_and_remember_me_cookie_attributes(client: TestClient) -> None:
    client.post(
        "/api/auth/register",
        json={
            "full_name": "Dawit Mekonnen",
            "store_name": "Merkato Shop",
            "email": "dawit@example.com",
            "password": "secret-pass",
        },
    )
    client.cookies.clear()

    # Session login (remember_me=False -> no Max-Age)
    session_login = client.post(
        "/api/auth/login",
        json={"email": "dawit@example.com", "password": "secret-pass", "remember_me": False},
    )
    assert session_login.status_code == 200
    assert session_login.json()["email"] == "dawit@example.com"
    session_cookies = _extract_set_cookie_headers(session_login)
    assert "max-age=" not in session_cookies["access_token"].lower()

    # Remember-me login (remember_me=True -> Max-Age set)
    client.cookies.clear()
    remember_login = client.post(
        "/api/auth/login",
        json={"email": "dawit@example.com", "password": "secret-pass", "remember_me": True},
    )
    assert remember_login.status_code == 200
    remember_cookies = _extract_set_cookie_headers(remember_login)
    assert "max-age=" in remember_cookies["access_token"].lower()


def test_production_settings_enforce_secure_cookies(client: TestClient, monkeypatch) -> None:
    prod_settings = Settings(
        _env_file=None,
        ENV="production",
        COOKIE_SECURE=False,
        DATABASE_URL="postgresql+psycopg://app:prod-pass@db.bizledger.internal:5432/bizledger",
        CORS_ORIGINS=["https://app.bizledger.example"],
        ALLOWED_HOSTS=["api.bizledger.example"],
        JWT_SECRET_KEY="a-very-strong-production-secret-key-with-more-than-32-chars",
        RATE_LIMIT_ENABLED=True,
        REDIS_URL="rediss://redisuser:prod-redis-pass@redis.bizledger.internal:6379/0",
        RATE_LIMIT_HMAC_SECRET="a-very-strong-production-hmac-secret-with-more-than-32-chars",
    )
    assert prod_settings.effective_cookie_secure is True
    monkeypatch.setattr("app.api.routes.auth.get_settings", lambda: prod_settings)

    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": "Prod User",
            "store_name": "Prod Store",
            "email": "prod@example.com",
            "password": "password123",
        },
    )
    assert resp.status_code == 201
    cookie_headers = _extract_set_cookie_headers(resp)
    assert "Secure" in cookie_headers["access_token"]
    assert "Secure" in cookie_headers["csrf_token"]


def test_login_incorrect_credentials_returns_401(client: TestClient) -> None:
    client.post(
        "/api/auth/register",
        json={
            "full_name": "Hanna Girma",
            "store_name": "Piassa Goods",
            "email": "hanna@example.com",
            "password": "correct-password",
        },
    )
    client.cookies.clear()

    bad_password = client.post(
        "/api/auth/login",
        json={"email": "hanna@example.com", "password": "wrong-password"},
    )
    assert bad_password.status_code == 401

    unknown_email = client.post(
        "/api/auth/login",
        json={"email": "unknown@example.com", "password": "wrong-password"},
    )
    assert unknown_email.status_code == 401


def test_unauthenticated_access_rejected(client: TestClient) -> None:
    me_resp = client.get("/api/auth/me")
    assert me_resp.status_code == 401

    logout_resp = client.post("/api/auth/logout")
    assert logout_resp.status_code == 401


def test_logout_clears_cookies_and_invalidates_session(client: TestClient) -> None:
    client.post(
        "/api/auth/register",
        json={
            "full_name": "Yonas Alemu",
            "store_name": "Kazanchis Store",
            "email": "yonas@example.com",
            "password": "password123",
        },
    )
    csrf_token = client.cookies.get("csrf_token")
    assert csrf_token

    me_before = client.get("/api/auth/me")
    assert me_before.status_code == 200
    assert me_before.json()["email"] == "yonas@example.com"

    logout_resp = client.post(
        "/api/auth/logout",
        headers={"X-CSRF-Token": csrf_token},
    )
    assert logout_resp.status_code == 200

    me_after = client.get("/api/auth/me")
    assert me_after.status_code == 401


def test_csrf_validation_rejects_missing_invalid_and_bad_origin(client: TestClient) -> None:
    client.post(
        "/api/auth/register",
        json={
            "full_name": "Mulugeta Bekele",
            "store_name": "Megenagna Mart",
            "email": "mulugeta@example.com",
            "password": "password123",
        },
    )
    csrf_token = client.cookies.get("csrf_token")
    assert csrf_token

    # Missing X-CSRF-Token header
    missing_header = client.post("/api/auth/logout")
    assert missing_header.status_code == 403

    # Mismatched X-CSRF-Token header
    wrong_header = client.post(
        "/api/auth/logout",
        headers={"X-CSRF-Token": "tampered-token"},
    )
    assert wrong_header.status_code == 403

    # Disallowed Origin header
    bad_origin = client.post(
        "/api/auth/logout",
        headers={
            "X-CSRF-Token": csrf_token,
            "Origin": "https://evil.example.com",
        },
    )
    assert bad_origin.status_code == 403

    # Disallowed Referer header
    bad_referer = client.post(
        "/api/auth/logout",
        headers={
            "X-CSRF-Token": csrf_token,
            "Referer": "https://evil.example.com/attack.html",
        },
    )
    assert bad_referer.status_code == 403

    # Allowed Vite dev proxy Origin passes
    good_origin = client.post(
        "/api/auth/logout",
        headers={
            "X-CSRF-Token": csrf_token,
            "Origin": "http://localhost:5173",
        },
    )
    assert good_origin.status_code == 200


def test_expired_or_invalid_auth_token_rejected(client: TestClient) -> None:
    reg = client.post(
        "/api/auth/register",
        json={
            "full_name": "Rahel Tadesse",
            "store_name": "Sarbet Shop",
            "email": "rahel@example.com",
            "password": "password123",
        },
    )
    user_id = reg.json()["id"]
    settings = get_settings()

    # Expired JWT
    expired_jwt = create_access_token(user_id=user_id, expires_delta=timedelta(minutes=-5))
    client.cookies.set(settings.ACCESS_COOKIE_NAME, expired_jwt)
    assert client.get("/api/auth/me").status_code == 401

    # Tampered / malformed JWT
    client.cookies.set(settings.ACCESS_COOKIE_NAME, "not.a.valid.jwt")
    assert client.get("/api/auth/me").status_code == 401


def test_user_isolation_across_protected_resources(client: TestClient) -> None:
    """Verify two authenticated users cannot read or modify each other's resources."""
    records: dict[int, dict] = {}
    next_id = 1

    class _ItemIn(BaseModel):
        label: str
        user_id: int | None = None  # Deliberate spoof attempt field

    test_router = APIRouter(prefix="/api/_test-items")

    @test_router.post("", status_code=status.HTTP_201_CREATED)
    def create_item(
        payload: _ItemIn,
        current_user: User = Depends(get_current_user_for_mutation),
    ) -> dict:
        nonlocal next_id
        # Ownership comes strictly from current_user.id, ignoring payload.user_id
        item = {"id": next_id, "owner_id": current_user.id, "label": payload.label}
        records[next_id] = item
        next_id += 1
        return item

    @test_router.get("/{item_id}")
    def read_item(
        item_id: int,
        current_user: User = Depends(get_current_user),
    ) -> dict:
        item = records.get(item_id)
        if item is None or item["owner_id"] != current_user.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
        return item

    app.include_router(test_router)
    try:
        # Register User A and create a protected item (attempting to spoof user_id=999)
        user_a_resp = client.post(
            "/api/auth/register",
            json={
                "full_name": "User A",
                "store_name": "Store A",
                "email": "usera@example.com",
                "password": "password123",
            },
        )
        user_a_id = user_a_resp.json()["id"]
        csrf_a = client.cookies.get("csrf_token")

        create_a = client.post(
            "/api/_test-items",
            json={"label": "User A Secret Ledger", "user_id": 999},
            headers={"X-CSRF-Token": csrf_a},
        )
        assert create_a.status_code == 201
        item_a_id = create_a.json()["id"]
        assert create_a.json()["owner_id"] == user_a_id

        # User A can read their own item
        assert client.get(f"/api/_test-items/{item_a_id}").status_code == 200

        # Register User B (switches active session cookies to User B)
        client.cookies.clear()
        client.post(
            "/api/auth/register",
            json={
                "full_name": "User B",
                "store_name": "Store B",
                "email": "userb@example.com",
                "password": "password123",
            },
        )

        # User B cannot access User A's item
        read_b = client.get(f"/api/_test-items/{item_a_id}")
        assert read_b.status_code == 404
    finally:
        app.routes[:] = [
            route for route in app.routes if getattr(route, "path", "").startswith("/api/_test-items") is False
        ]


def test_register_enforces_minimum_8_char_password(client: TestClient) -> None:
    too_short = client.post(
        "/api/auth/register",
        json={
            "full_name": "Short Pass",
            "store_name": "Test Store",
            "email": "short@example.com",
            "password": "1234567",
        },
    )
    assert too_short.status_code == 422

    exact_eight = client.post(
        "/api/auth/register",
        json={
            "full_name": "Valid Pass",
            "store_name": "Test Store",
            "email": "valid8@example.com",
            "password": "12345678",
        },
    )
    assert exact_eight.status_code == 201


def test_csrf_rejects_injected_unsigned_and_cross_user_tokens(client: TestClient) -> None:
    # Register User A and capture their signed CSRF token
    client.post(
        "/api/auth/register",
        json={
            "full_name": "User One",
            "store_name": "Store One",
            "email": "csrf1@example.com",
            "password": "password123",
        },
    )
    csrf_user_1 = client.cookies.get("csrf_token")
    assert csrf_user_1

    # Register User B (cookies now belong to User B)
    client.cookies.clear()
    client.post(
        "/api/auth/register",
        json={
            "full_name": "User Two",
            "store_name": "Store Two",
            "email": "csrf2@example.com",
            "password": "password123",
        },
    )

    # 1. Cookie-injection simulation: attacker sets matching unsigned cookie + header
    client.cookies.set("csrf_token", "injected.token")
    injected = client.post(
        "/api/auth/logout",
        headers={"X-CSRF-Token": "injected.token"},
    )
    assert injected.status_code == 403

    # 2. Cross-user CSRF token: User 1's valid HMAC token submitted under User 2's session
    client.cookies.set("csrf_token", csrf_user_1)
    cross_user = client.post(
        "/api/auth/logout",
        headers={"X-CSRF-Token": csrf_user_1},
    )
    assert cross_user.status_code == 403


def test_origin_null_and_spoofed_host_rejected(client: TestClient) -> None:
    client.post(
        "/api/auth/register",
        json={
            "full_name": "Origin User",
            "store_name": "Origin Store",
            "email": "origin@example.com",
            "password": "password123",
        },
    )
    csrf_token = client.cookies.get("csrf_token")

    null_origin = client.post(
        "/api/auth/logout",
        headers={"X-CSRF-Token": csrf_token, "Origin": "null"},
    )
    assert null_origin.status_code == 403

    spoofed_host = client.post(
        "/api/auth/logout",
        headers={
            "X-CSRF-Token": csrf_token,
            "Host": "evil.example.com",
            "Origin": "http://evil.example.com",
        },
    )
    assert spoofed_host.status_code == 400

    bad_origin = client.post(
        "/api/auth/logout",
        headers={
            "X-CSRF-Token": csrf_token,
            "Origin": "http://evil.example.com",
        },
    )
    assert bad_origin.status_code == 403


def test_jwt_rejects_missing_iat_none_alg_and_non_positive_sub(client: TestClient) -> None:
    settings = get_settings()
    now = datetime.now(UTC)

    # Token missing required iat claim
    no_iat = jwt.encode(
        {"sub": "1", "type": "access", "exp": now + timedelta(minutes=10)},
        settings.JWT_SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM,
    )
    client.cookies.set(settings.ACCESS_COOKIE_NAME, no_iat)
    assert client.get("/api/auth/me").status_code == 401

    # Unsigned alg=none token
    alg_none = jwt.encode(
        {"sub": "1", "type": "access", "iat": now, "exp": now + timedelta(minutes=10)},
        "",
        algorithm="none",
    )
    client.cookies.set(settings.ACCESS_COOKIE_NAME, alg_none)
    assert client.get("/api/auth/me").status_code == 401

    # Non-positive subject
    zero_sub = create_access_token(user_id=0, expires_delta=timedelta(minutes=10))
    client.cookies.set(settings.ACCESS_COOKIE_NAME, zero_sub)
    assert client.get("/api/auth/me").status_code == 401


def test_security_settings_validation() -> None:
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL="postgresql+psycopg://app:prod-pass@db.bizledger.internal:5432/bizledger",
            CORS_ORIGINS=["https://app.bizledger.example"],
            ALLOWED_HOSTS=["api.bizledger.example"],
            JWT_SECRET_KEY="short",
            RATE_LIMIT_ENABLED=True,
            REDIS_URL="rediss://redisuser:prod-redis-pass@redis.bizledger.internal:6379/0",
            RATE_LIMIT_HMAC_SECRET="a-very-strong-production-hmac-secret-with-more-than-32-chars",
        )

    with pytest.raises(ValidationError):
        Settings(_env_file=None, JWT_ALGORITHM="none")

    with pytest.raises(ValidationError):
        Settings(_env_file=None, COOKIE_SAMESITE="none", COOKIE_SECURE=False, ENV="development")

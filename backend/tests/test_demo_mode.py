"""Comprehensive regression tests for public portfolio demo mode, isolation, cleanup, and SPA serving."""

from __future__ import annotations

from collections.abc import Generator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from decimal import Decimal
import os
from pathlib import Path
import uuid

from fastapi.testclient import TestClient
import pytest
from pydantic import ValidationError
import redis as sync_redis
from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings
from app.core.database import get_db
from app.core.security import hash_password
from app.main import _API_CSP, _SPA_CSP, create_app
from app.models.credit import CreditRepayment, CreditSale, Customer
from app.models.daily_closing import DailyClosing
from app.models.transaction import EntryKind, PaymentMethod, Transaction, TransactionType
from app.models.user import User
from app.services.demo_service import (
    DEMO_DISCREPANCY_AMOUNT,
    DEMO_DISCREPANCY_OFFSET_DAYS,
    DEMO_HISTORY_DAYS,
    DEMO_STORE_NAME,
    cleanup_expired_demo_workspaces,
    create_demo_workspace,
    get_ethiopia_today,
)


def _csrf_headers(client: TestClient, *, origin: str = "http://localhost:5173") -> dict[str, str]:
    token = client.cookies.get("csrf_token")
    headers = {"Origin": origin}
    if token:
        headers["X-CSRF-Token"] = token
    return headers


def _make_demo_app_client(
    db_session: Session,
    *,
    demo_mode: bool = True,
    max_workspaces: int = 50,
    demo_ttl_minutes: int = 120,
    serve_spa: bool = False,
    spa_dir: Path | None = None,
    rate_limit_enabled: bool = False,
    redis_url: str | None = None,
    demo_create_ip_limit: int = 10,
) -> Generator[TestClient, None, None]:
    kwargs: dict = {
        "ENV": "testing",
        "DEMO_MODE": demo_mode,
        "DEMO_MAX_ACTIVE_WORKSPACES": max_workspaces,
        "DEMO_SESSION_EXPIRE_MINUTES": demo_ttl_minutes,
        "DEMO_CREATE_IP_LIMIT": demo_create_ip_limit,
        "DEMO_CREATE_IP_WINDOW_SECONDS": 3600,
        "SERVE_SPA": serve_spa,
        "SPA_DIST_DIR": str(spa_dir) if spa_dir else None,
        "RATE_LIMIT_ENABLED": rate_limit_enabled,
        "REDIS_URL": redis_url,
        "RATE_LIMIT_HMAC_SECRET": "test-hmac-secret-at-least-32-bytes-long!" if rate_limit_enabled else None,
    }
    settings = Settings(**kwargs)
    application = create_app(app_settings=settings)

    def _override_get_db() -> Generator[Session, None, None]:
        yield db_session

    application.dependency_overrides[get_db] = _override_get_db
    try:
        with TestClient(application) as tc:
            yield tc
    finally:
        application.dependency_overrides.clear()


def _create_regular_user(db: Session, *, email: str) -> User:
    user = User(
        full_name="Regular Merchant",
        store_name="Real Addis Shop",
        email=email,
        password_hash=hash_password("StrongPass123!"),
        is_demo=False,
        demo_expires_at=None,
    )
    db.add(user)
    db.flush()
    db.add(
        Transaction(
            user_id=user.id,
            business_date=get_ethiopia_today(),
            transaction_time=datetime.now(UTC).time().replace(microsecond=0, tzinfo=None),
            entry_kind=EntryKind.OPERATING.value,
            type=TransactionType.INCOME.value,
            amount=Decimal("1234.56"),
            description="Ordinary merchant sale",
            category="Sales",
            payment_method=PaymentMethod.CASH.value,
            status="Completed",
        )
    )
    db.commit()
    db.refresh(user)
    return user


# --- D01 & D19: Default disabled, config validation, production mode preserved ---


def test_demo_disabled_by_default(db_session: Session) -> None:
    """D01: DEMO_MODE defaults to false; /api/demo/* mutating routes return 404."""
    settings = Settings(ENV="testing")
    assert settings.DEMO_MODE is False
    assert settings.SERVE_SPA is False

    gen = _make_demo_app_client(db_session, demo_mode=False)
    tc = next(gen)
    try:
        status_resp = tc.get("/api/demo/status")
        assert status_resp.status_code == 200
        assert status_resp.json() == {
            "demo_mode": False,
            "registration_enabled": True,
            "session_ttl_minutes": None,
        }

        launch = tc.post("/api/demo/session?demo=true", headers={"Origin": "http://localhost:5173"})
        assert launch.status_code == 404
        assert launch.json()["code"] == "DEMO_MODE_DISABLED"

        reg = tc.post(
            "/api/auth/register",
            json={
                "full_name": "Normal Owner",
                "store_name": "Normal Store",
                "email": f"normal-{uuid.uuid4().hex[:8]}@example.com",
                "password": "ValidPassword123!",
            },
            headers={"Origin": "http://localhost:5173"},
        )
        assert reg.status_code == 201
        assert reg.json()["is_demo"] is False
        assert reg.json()["demo_expires_at"] is None
    finally:
        gen.close()


def test_demo_production_settings_validation() -> None:
    """D19: Production demo mode keeps strict TLS, Redis, CORS, Host, and TTL validations."""
    base = {
        "ENV": "production",
        "DEMO_MODE": True,
        "DATABASE_URL": "postgresql+psycopg://u:p@db.example.neon.tech/bizledger_demo?sslmode=require",
        "JWT_SECRET_KEY": "j" * 40,
        "CORS_ORIGINS": ["https://bizledger-demo.onrender.com"],
        "ALLOWED_HOSTS": ["bizledger-demo.onrender.com"],
        "RATE_LIMIT_ENABLED": True,
        "REDIS_URL": "rediss://default:secret@example.upstash.io:6379",
        "RATE_LIMIT_HMAC_SECRET": "r" * 40,
    }
    valid = Settings(**base)
    assert valid.DEMO_MODE is True
    assert valid.effective_cookie_secure is True

    with pytest.raises(ValidationError):
        Settings(**{**base, "SERVE_SPA": True, "SPA_DIST_DIR": None})

    with pytest.raises(ValidationError):
        Settings(**{**base, "DEMO_SESSION_EXPIRE_MINUTES": 1440})

    with pytest.raises(ValidationError):
        Settings(**{**base, "RATE_LIMIT_ENABLED": False})

    with pytest.raises(ValidationError):
        Settings(**{**base, "REDIS_URL": "redis://example.upstash.io:6379"})


def test_demo_mode_disables_registration_and_password_login(db_session: Session) -> None:
    """When DEMO_MODE=true, /api/auth/register and /api/auth/login are blocked."""
    _create_regular_user(db_session, email="owner-blocked@example.com")
    gen = _make_demo_app_client(db_session, demo_mode=True)
    tc = next(gen)
    try:
        reg = tc.post(
            "/api/auth/register",
            json={
                "full_name": "Visitor",
                "store_name": "Test",
                "email": "visitor@example.com",
                "password": "ValidPassword123!",
            },
            headers={"Origin": "http://localhost:5173"},
        )
        assert reg.status_code == 403
        assert reg.json()["code"] == "DEMO_REGISTRATION_DISABLED"

        login = tc.post(
            "/api/auth/login",
            json={"email": "owner-blocked@example.com", "password": "StrongPass123!"},
            headers={"Origin": "http://localhost:5173"},
        )
        assert login.status_code == 403
        assert login.json()["code"] == "DEMO_LOGIN_DISABLED"
    finally:
        gen.close()


# --- D02, D03, D04, D05, D06, D07, D08, D09 ---


def test_demo_creation_seed_reconciliation_and_reports(db_session: Session) -> None:
    """D02, D06, D07, D08, D09: Seeded workspace reconciles across API/DB, analytics, and closed-day guards."""
    gen = _make_demo_app_client(db_session, demo_mode=True)
    tc = next(gen)
    try:
        status_resp = tc.get("/api/demo/status")
        assert status_resp.status_code == 200
        assert status_resp.json()["demo_mode"] is True
        assert status_resp.json()["registration_enabled"] is False

        launch = tc.post("/api/demo/session", headers={"Origin": "http://localhost:5173"})
        assert launch.status_code == 201
        user_data = launch.json()
        assert user_data["is_demo"] is True
        assert user_data["store_name"] == DEMO_STORE_NAME
        assert user_data["demo_expires_at"] is not None
        assert "access_token" in tc.cookies
        assert "csrf_token" in tc.cookies

        today = get_ethiopia_today()
        today_iso = today.isoformat()

        # Verify DB row counts match realistic 30-day history.
        uid = user_data["id"]
        tx_count = db_session.scalar(select(func.count(Transaction.id)).where(Transaction.user_id == uid))
        closings_count = db_session.scalar(select(func.count(DailyClosing.id)).where(DailyClosing.user_id == uid))
        cust_count = db_session.scalar(select(func.count(Customer.id)).where(Customer.user_id == uid))
        assert tx_count >= 120
        assert closings_count == DEMO_HISTORY_DAYS
        assert cust_count == 5

        # D06: Dashboard summary reconciles identically with raw DB sums for today.
        dash = tc.get(f"/api/dashboard?date={today_iso}")
        assert dash.status_code == 200
        dash_json = dash.json()
        closing = tc.get(f"/api/closings/{today_iso}")
        assert closing.status_code == 200
        closing_json = closing.json()
        assert closing_json["status"] == "open"
        assert Decimal(closing_json["expected_cash"]) == (
            Decimal(closing_json["opening_cash"]) + Decimal(dash_json["net_drawer_movement"])
        )

        # Verify exact reconciliation against DB operating income & expenses for today.
        today_txs = list(
            db_session.scalars(
                select(Transaction).where(
                    Transaction.user_id == uid,
                    Transaction.business_date == today,
                    Transaction.status == "Completed",
                )
            ).all()
        )
        db_operating_income = sum(
            (t.amount for t in today_txs if t.entry_kind in ("operating", "credit_sale") and t.type == "income"),
            Decimal("0.00"),
        )
        db_operating_expenses = sum(
            (t.amount for t in today_txs if t.entry_kind == "operating" and t.type == "expense"),
            Decimal("0.00"),
        )
        assert Decimal(dash_json["total_income"]) == db_operating_income
        assert Decimal(dash_json["total_expenses"]) == db_operating_expenses

        # Credit summary shows overdue, paid-at-sale, subsequent repayments, and exact outstanding.
        credit_sum = tc.get(f"/api/credit/summary?date={today_iso}&period=30d")
        assert credit_sum.status_code == 200
        cjson = credit_sum.json()
        assert Decimal(cjson["total_outstanding_current"]) == Decimal("7800.00")
        assert Decimal(cjson["overdue_balance"]) == Decimal("2500.00")
        assert Decimal(cjson["initial_payments_in_period"]) > Decimal("0.00")
        assert Decimal(cjson["subsequent_repayments_in_period"]) > Decimal("0.00")

        # Historical discrepancy day is closed with -150.00 shortfall.
        discrepancy_date = (today - timedelta(days=DEMO_DISCREPANCY_OFFSET_DAYS)).isoformat()
        disc_closing = tc.get(f"/api/closings/{discrepancy_date}")
        assert disc_closing.status_code == 200
        assert disc_closing.json()["status"] == "closed"
        assert Decimal(disc_closing.json()["difference"]) == DEMO_DISCREPANCY_AMOUNT

        # D07: 7d and 30d analytics reports contain real non-empty comparison data.
        analytics = tc.get(f"/api/analytics/performance?date={today_iso}&range=30")
        assert analytics.status_code == 200
        ajson = analytics.json()
        assert len(ajson["series"]) == 30
        assert ajson["vs_previous_day"]["operating_income"]["baseline"] is not None
        assert ajson["vs_previous_7_closed_avg"]["sample_size"] == 7

        # D08: Open current business day accepts a new transaction.
        tx_create = tc.post(
            "/api/transactions",
            json={
                "description": "Demo visitor espresso sale",
                "category": "Sales",
                "amount": "250.00",
                "entry_kind": "operating",
                "type": "income",
                "payment_method": "cash",
                "business_date": today_iso,
                "transaction_time": "16:20:00",
            },
            headers=_csrf_headers(tc),
        )
        assert tx_create.status_code == 201

        # D09: Prior closed business day rejects mutations with HTTP 409.
        yesterday_iso = (today - timedelta(days=1)).isoformat()
        blocked_tx = tc.post(
            "/api/transactions",
            json={
                "description": "Should fail on closed day",
                "category": "Sales",
                "amount": "100.00",
                "entry_kind": "operating",
                "type": "income",
                "payment_method": "cash",
                "business_date": yesterday_iso,
                "transaction_time": "12:00:00",
            },
            headers=_csrf_headers(tc),
        )
        assert blocked_tx.status_code == 409

        # Re-calling /api/demo/session with valid cookie reuses same workspace.
        reused = tc.post("/api/demo/session", headers={"Origin": "http://localhost:5173"})
        assert reused.status_code == 200
        assert reused.headers.get("X-Demo-Reused") == "true"
        assert reused.json()["id"] == uid
    finally:
        gen.close()


def test_demo_two_visitors_isolated_including_credit_and_reset(db_session: Session) -> None:
    """D03, D04, D05: Two independent visitors have isolated transactions, credit sales, repayments, and reset."""
    settings = Settings(ENV="testing", DEMO_MODE=True)
    app_a = create_app(app_settings=settings)
    app_b = create_app(app_settings=settings)

    def _override() -> Generator[Session, None, None]:
        yield db_session

    app_a.dependency_overrides[get_db] = _override
    app_b.dependency_overrides[get_db] = _override

    today_iso = get_ethiopia_today().isoformat()
    try:
        with TestClient(app_a) as ca, TestClient(app_b) as cb:
            ua = ca.post("/api/demo/session", headers={"Origin": "http://localhost:5173"}).json()
            ub = cb.post("/api/demo/session", headers={"Origin": "http://localhost:5173"}).json()
            assert ua["id"] != ub["id"]
            assert ua["email"] != ub["email"]

            # D04: Visitor A adds a transaction; Visitor B totals stay untouched.
            b_dash_before = cb.get(f"/api/dashboard?date={today_iso}").json()
            tx_a = ca.post(
                "/api/transactions",
                json={
                    "description": "Visitor A secret sale",
                    "category": "Sales",
                    "amount": "900.00",
                    "entry_kind": "operating",
                    "type": "income",
                    "payment_method": "cash",
                    "business_date": today_iso,
                    "transaction_time": "17:00:00",
                },
                headers=_csrf_headers(ca),
            )
            assert tx_a.status_code == 201
            b_dash_after = cb.get(f"/api/dashboard?date={today_iso}").json()
            assert b_dash_after["total_income"] == b_dash_before["total_income"]

            # D05: Visitor A creates customer, credit sale, and repayment; Visitor B cannot read/repay them.
            cust_a = ca.post(
                "/api/credit/customers",
                json={"name": "Visitor A Only Customer"},
                headers=_csrf_headers(ca),
            )
            assert cust_a.status_code == 201
            cust_a_id = cust_a.json()["id"]

            sale_a = ca.post(
                "/api/credit/sales",
                json={
                    "customer_id": cust_a_id,
                    "description": "Private credit sale A",
                    "amount": "1500.00",
                    "initial_payment_amount": "500.00",
                    "initial_payment_method": "cash",
                    "business_date": today_iso,
                    "transaction_time": "17:10:00",
                },
                headers=_csrf_headers(ca),
            )
            assert sale_a.status_code == 201
            sale_a_id = sale_a.json()["id"]

            rep_a = ca.post(
                f"/api/credit/sales/{sale_a_id}/repayments",
                json={
                    "amount": "300.00",
                    "payment_method": "cash",
                    "business_date": today_iso,
                    "transaction_time": "17:15:00",
                },
                headers=_csrf_headers(ca),
            )
            assert rep_a.status_code == 201

            assert cb.get(f"/api/credit/customers/{cust_a_id}").status_code == 404
            assert cb.get(f"/api/credit/sales/{sale_a_id}").status_code == 404
            assert (
                cb.post(
                    f"/api/credit/sales/{sale_a_id}/repayments",
                    json={
                        "amount": "100.00",
                        "payment_method": "cash",
                        "business_date": today_iso,
                        "transaction_time": "17:20:00",
                    },
                    headers=_csrf_headers(cb),
                ).status_code
                == 404
            )

            # Resetting Visitor A restores A to default sample data without touching Visitor B.
            reset_a = ca.post("/api/demo/reset", headers=_csrf_headers(ca))
            assert reset_a.status_code == 200
            a_custs_after = ca.get("/api/credit/customers").json()["items"]
            assert all(c["name"] != "Visitor A Only Customer" for c in a_custs_after)
            b_summary_after_reset = cb.get(f"/api/credit/summary?date={today_iso}&period=30d").json()
            assert Decimal(b_summary_after_reset["total_outstanding_current"]) == Decimal("7800.00")

            # Exit deletes ONLY Visitor A's workspace.
            exit_a = ca.post("/api/demo/exit", headers=_csrf_headers(ca))
            assert exit_a.status_code == 200
            assert db_session.get(User, ua["id"]) is None
            assert db_session.get(User, ub["id"]) is not None
    finally:
        app_a.dependency_overrides.clear()
        app_b.dependency_overrides.clear()


# --- D12, D13, D14: Expiry, FK-safe cleanup, ordinary user preservation ---


def test_expired_demo_session_rejected_and_cleaned_without_touching_regular_users(
    db_session: Session,
) -> None:
    """D12, D13, D14: Expired demo returns 401 DEMO_SESSION_EXPIRED; cleanup leaves non-demo & active demo untouched."""
    regular = _create_regular_user(db_session, email=f"real-{uuid.uuid4().hex[:8]}@example.com")
    gen = _make_demo_app_client(db_session, demo_mode=True, demo_ttl_minutes=30)
    tc = next(gen)
    try:
        expired_resp = tc.post("/api/demo/session", headers={"Origin": "http://localhost:5173"})
        assert expired_resp.status_code == 201
        expired_uid = expired_resp.json()["id"]

        # Create a second active demo workspace that must survive cleanup.
        settings = Settings(ENV="testing", DEMO_MODE=True)
        active_demo, _reused, _ = create_demo_workspace(db_session, settings=settings)

        # Force the first demo user into expired state.
        expired_user = db_session.get(User, expired_uid)
        assert expired_user is not None
        expired_user.demo_expires_at = datetime.now(UTC) - timedelta(minutes=5)
        db_session.commit()

        # D12: API rejects expired demo cookie with structured DEMO_SESSION_EXPIRED.
        me_expired = tc.get("/api/auth/me")
        assert me_expired.status_code == 401
        assert me_expired.json()["code"] == "DEMO_SESSION_EXPIRED"

        # D13 & D14: Cleanup deletes ONLY expired demo user and all its child rows.
        deleted = cleanup_expired_demo_workspaces(db_session, batch_size=10)
        assert deleted == 1
        assert db_session.get(User, expired_uid) is None
        assert (
            db_session.scalar(select(func.count(Transaction.id)).where(Transaction.user_id == expired_uid))
            == 0
        )
        assert (
            db_session.scalar(select(func.count(CreditSale.id)).where(CreditSale.user_id == expired_uid))
            == 0
        )
        assert (
            db_session.scalar(select(func.count(CreditRepayment.id)).where(CreditRepayment.user_id == expired_uid))
            == 0
        )

        # Ordinary non-demo user and active demo user survive untouched.
        assert db_session.get(User, regular.id) is not None
        assert (
            db_session.scalar(select(func.count(Transaction.id)).where(Transaction.user_id == regular.id))
            == 1
        )
        assert db_session.get(User, active_demo.id) is not None
    finally:
        gen.close()


# --- D15: Concurrent initialization deduplication ---


def test_concurrent_demo_init_key_creates_single_workspace(
    test_session_factory: sessionmaker[Session],
) -> None:
    """D15: Parallel workspace creations sharing an init_key produce exactly one demo user."""
    init_key = uuid.uuid4()
    settings = Settings(ENV="testing", DEMO_MODE=True, DEMO_MAX_ACTIVE_WORKSPACES=50)
    created_ids: list[int] = []

    def _worker() -> tuple[int, bool]:
        with test_session_factory() as sess:
            user, reused, _stats = create_demo_workspace(sess, settings=settings, init_key=init_key)
            return user.id, reused

    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: _worker(), range(4)))

        ids = {uid for uid, _ in results}
        created_ids.extend(ids)
        assert len(ids) == 1
        assert sum(1 for _, reused in results if not reused) == 1
        assert sum(1 for _, reused in results if reused) == 3
    finally:
        with test_session_factory() as sess:
            for uid in created_ids:
                user = sess.get(User, uid)
                if user and user.is_demo:
                    user.demo_expires_at = datetime.now(UTC) - timedelta(seconds=1)
            sess.commit()
            cleanup_expired_demo_workspaces(sess, batch_size=20)


def test_init_key_cannot_hijack_another_visitors_workspace(db_session: Session) -> None:
    """
    Part 2 security invariant: An Idempotency-Key alone never grants access to another
    visitor's workspace. Only the browser holding the matching HttpOnly demo_init_nonce
    cookie may deduplicate/recover its own workspace; expired workspaces cannot be resurrected.
    """
    settings = Settings(ENV="testing", DEMO_MODE=True, DEMO_MAX_ACTIVE_WORKSPACES=50)
    application = create_app(app_settings=settings)

    def _override() -> Generator[Session, None, None]:
        yield db_session

    application.dependency_overrides[get_db] = _override
    init_key = str(uuid.uuid4())
    origin_headers = {"Origin": "http://localhost:5173", "Idempotency-Key": init_key}

    try:
        with (
            TestClient(application) as browser_a,
            TestClient(application) as browser_b,
            TestClient(application) as browser_c,
            TestClient(application) as browser_d,
        ):
            # Browser A fetches status to receive its server-issued HttpOnly demo_init_nonce cookie.
            st_a = browser_a.get("/api/demo/status")
            assert st_a.status_code == 200
            nonce_a = browser_a.cookies.get("demo_init_nonce")
            assert nonce_a is not None
            assert "HttpOnly" in st_a.headers.get("set-cookie", "")

            r_a = browser_a.post("/api/demo/session", headers=origin_headers)
            assert r_a.status_code == 201
            uid_a = r_a.json()["id"]

            # Capture stored DB hash (bound UUID) for negative test D.
            stored_bound_key = db_session.get(User, uid_a).demo_init_key
            assert stored_bound_key is not None
            assert str(stored_bound_key) != init_key

            # Legitimate retry by Browser A after simulated lost response (no access_token, keeps nonce_a).
            browser_a.cookies.delete("access_token")
            browser_a.cookies.delete("csrf_token")
            r_a_retry = browser_a.post("/api/demo/session", headers=origin_headers)
            assert r_a_retry.status_code == 200
            assert r_a_retry.headers.get("X-Demo-Reused") == "true"
            assert r_a_retry.json()["id"] == uid_a

            # Independent Browser B has its own nonce_b and replays Browser A's Idempotency-Key -> MUST isolate.
            assert browser_b.get("/api/demo/status").status_code == 200
            assert browser_b.cookies.get("demo_init_nonce") != nonce_a
            r_b = browser_b.post("/api/demo/session", headers=origin_headers)
            assert r_b.status_code == 201
            assert r_b.json()["id"] != uid_a

            # Independent Browser C has NO nonce cookie and sends A's Idempotency-Key -> MUST isolate.
            r_c = browser_c.post("/api/demo/session", headers=origin_headers)
            assert r_c.status_code == 201
            assert r_c.json()["id"] != uid_a

            # Independent Browser D tries the raw DB demo_init_key UUID directly -> MUST isolate.
            assert browser_d.get("/api/demo/status").status_code == 200
            r_d = browser_d.post(
                "/api/demo/session",
                headers={"Origin": "http://localhost:5173", "Idempotency-Key": str(stored_bound_key)},
            )
            assert r_d.status_code == 201
            assert r_d.json()["id"] != uid_a

            # Expire Workspace A; retrying with (nonce_a, init_key) must NOT resurrect Workspace A.
            user_a = db_session.get(User, uid_a)
            user_a.demo_expires_at = datetime.now(UTC) - timedelta(minutes=2)
            db_session.commit()

            me_expired = browser_a.get("/api/auth/me")
            assert me_expired.status_code == 401
            assert me_expired.json()["code"] == "DEMO_SESSION_EXPIRED"

            r_a_after_exp = browser_a.post("/api/demo/session", headers=origin_headers)
            assert r_a_after_exp.status_code == 201
            assert r_a_after_exp.json()["id"] != uid_a
            assert db_session.get(User, uid_a) is None
    finally:
        application.dependency_overrides.clear()


# --- D16: Redis rate limiting ---


def test_demo_creation_rate_limited_via_redis(db_session: Session) -> None:
    """D16: Repeated demo creation requests from the same IP hit HTTP 429 DEMO_RATE_LIMITED."""
    redis_url = os.getenv("TEST_REDIS_URL")
    if not redis_url:
        pytest.skip("TEST_REDIS_URL not configured")

    client_redis = sync_redis.Redis.from_url(redis_url)
    client_redis.flushdb()
    client_redis.close()

    settings = Settings(
        ENV="testing",
        DEMO_MODE=True,
        RATE_LIMIT_ENABLED=True,
        REDIS_URL=redis_url,
        RATE_LIMIT_HMAC_SECRET="demo-rate-limit-test-secret-32-bytes!",
        DEMO_CREATE_IP_LIMIT=2,
        DEMO_CREATE_IP_WINDOW_SECONDS=3600,
    )
    application = create_app(app_settings=settings)

    def _override() -> Generator[Session, None, None]:
        yield db_session

    application.dependency_overrides[get_db] = _override
    try:
        with TestClient(application, client=("203.0.113.10", 50000)) as tc:
            r1 = tc.post("/api/demo/session", headers={"Origin": "http://localhost:5173"})
            tc.cookies.clear()
            r2 = tc.post("/api/demo/session", headers={"Origin": "http://localhost:5173"})
            tc.cookies.clear()
            r3 = tc.post("/api/demo/session", headers={"Origin": "http://localhost:5173"})
            assert r1.status_code == 201
            assert r2.status_code == 201
            assert r3.status_code == 429
            assert r3.json()["code"] == "DEMO_RATE_LIMITED"
            assert int(r3.headers.get("Retry-After", "0")) >= 1
    finally:
        application.dependency_overrides.clear()


# --- D17: Single-origin SPA serving, CSP separation, traversal guard ---


def test_single_origin_spa_serving_and_csp(db_session: Session, tmp_path: Path) -> None:
    """D17: SPA fallback serves index.html with SPA CSP, preserves JSON 404 + API CSP for /api/*, blocks traversal."""
    assets_dir = tmp_path / "assets"
    assets_dir.mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><html><body>BizLedger SPA</body></html>", encoding="utf-8")
    (assets_dir / "app-abc123.js").write_text("console.log('ok');", encoding="utf-8")

    gen = _make_demo_app_client(db_session, demo_mode=True, serve_spa=True, spa_dir=tmp_path)
    tc = next(gen)
    try:
        for spa_route in ("/", "/demo", "/transactions", "/credit/1", "/analytics", "/closing"):
            resp = tc.get(spa_route)
            assert resp.status_code == 200
            assert "BizLedger SPA" in resp.text
            assert resp.headers["Content-Security-Policy"] == _SPA_CSP
            assert resp.headers["Cache-Control"] == "no-cache, must-revalidate"

        asset = tc.get("/assets/app-abc123.js")
        assert asset.status_code == 200
        assert "immutable" in asset.headers["Cache-Control"]
        assert asset.headers["Content-Security-Policy"] == _SPA_CSP

        missing_asset = tc.get("/assets/missing.js")
        assert missing_asset.status_code == 404

        missing_api = tc.get("/api/does-not-exist")
        assert missing_api.status_code == 404
        assert missing_api.headers["Content-Security-Policy"] == _API_CSP

        api_status = tc.get("/api/demo/status")
        assert api_status.status_code == 200
        assert api_status.headers["Content-Security-Policy"] == _API_CSP

        traversal = tc.get("/..%2F..%2Fetc%2Fpasswd")
        assert traversal.status_code in (200, 404)
        assert "root:" not in traversal.text
    finally:
        gen.close()

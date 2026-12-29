from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import Numeric, inspect
from sqlalchemy.exc import OperationalError

from app.core.database import Base, get_db
from app.main import app
from app.models import DailyClosing, Transaction, User


def test_models_registered_and_use_numeric_precision() -> None:
    """Verify core tables exist on Base.metadata and monetary columns use NUMERIC(12, 2)."""
    table_names = set(Base.metadata.tables.keys())
    assert {
        "users",
        "transactions",
        "transaction_idempotency_keys",
        "daily_closings",
        "customers",
        "credit_sales",
        "credit_repayments",
        "credit_idempotency_keys",
    }.issubset(table_names)

    tx_amount_col = Transaction.__table__.c.amount
    assert isinstance(tx_amount_col.type, Numeric)
    assert tx_amount_col.type.precision == 12
    assert tx_amount_col.type.scale == 2

    closing_cols = DailyClosing.__table__.c
    for col_name in (
        "opening_cash",
        "counted_cash",
        "cash_income_snapshot",
        "cash_expenses_snapshot",
        "digital_income_snapshot",
        "digital_expenses_snapshot",
        "bank_deposits_snapshot",
        "bank_withdrawals_snapshot",
        "owner_withdrawals_snapshot",
        "owner_contributions_snapshot",
        "expected_cash_snapshot",
        "difference_snapshot",
    ):
        col = closing_cols[col_name]
        assert isinstance(col.type, Numeric)
        assert col.type.precision == 12
        assert col.type.scale == 2

    # Ensure unique (user_id, business_date) constraint is defined on daily_closings
    unique_names = {c.name for c in DailyClosing.__table__.constraints}
    assert "uq_daily_closings_user_date" in unique_names
    assert User.__tablename__ == "users"


def test_health_endpoint_ok_with_mocked_session() -> None:
    """Verify /api/health returns 200 when database query succeeds."""

    class _HealthySession:
        def execute(self, _stmt):
            return 1

    def _override_db():
        yield _HealthySession()

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.get("/api/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok", "database": "connected"}
    finally:
        app.dependency_overrides.clear()


def test_health_endpoint_returns_503_when_db_unavailable() -> None:
    """Verify /api/health returns 503 when PostgreSQL is unreachable."""

    class _BrokenSession:
        def execute(self, _stmt):
            raise OperationalError("SELECT 1", {}, Exception("connection refused"))

    def _override_db():
        yield _BrokenSession()

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.get("/api/health")
        assert resp.status_code == 503
        assert resp.json()["detail"] == "Database connection failed"
    finally:
        app.dependency_overrides.clear()

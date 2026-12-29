"""PostgreSQL integration tests for performance analytics (RC-12/13), CSV exports (RC-22), and legacy snapshot compatibility (RC-25)."""

from datetime import date, time
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.models.daily_closing import ClosingStatus, DailyClosing
from app.models.transaction import EntryKind, PaymentMethod, Transaction, TransactionStatus, TransactionType
from app.models.user import User
from app.services.closing_service import get_daily_closing


def _register(client: TestClient, email: str) -> str:
    client.cookies.clear()
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": "Analytics Owner",
            "store_name": "Merkato Shop",
            "email": email,
            "password": "password123",
        },
    )
    assert resp.status_code == 201
    return client.cookies["csrf_token"]


def test_rc12_and_rc13_analytics_comparisons_and_edge_cases(client: TestClient) -> None:
    """Verify RC-12 mandatory comparison example and RC-13 zero/negative/missing/provisional edge cases."""
    csrf = _register(client, "rc12_13@example.com")

    # Yesterday (2026-12-10): cash sales ETB 10,000, credit ETB 0 (closed day)
    d_yest = "2026-12-10"
    client.put(f"/api/closings/{d_yest}/opening-cash", headers={"X-CSRF-Token": csrf}, json={"opening_cash": "0.00"})
    client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "operating",
            "type": "income",
            "amount": "10000.00",
            "description": "Cash sales",
            "category": "Sales",
            "payment_method": "cash",
            "business_date": d_yest,
            "transaction_time": "10:00",
        },
    )
    client.post(f"/api/closings/{d_yest}/close", headers={"X-CSRF-Token": csrf}, json={"counted_cash": "10000.00"})

    # Today (2026-12-11): cash sales ETB 8,000 + unpaid credit sales ETB 5,000 (open -> provisional)
    d_today = "2026-12-11"
    client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "operating",
            "type": "income",
            "amount": "8000.00",
            "description": "Today cash sales",
            "category": "Sales",
            "payment_method": "cash",
            "business_date": d_today,
            "transaction_time": "10:00",
        },
    )
    cust_id = client.post("/api/credit/customers", headers={"X-CSRF-Token": csrf}, json={"name": "Marta"}).json()["id"]
    sale_resp = client.post(
        "/api/credit/sales",
        headers={"X-CSRF-Token": csrf},
        json={
            "customer_id": cust_id,
            "description": "Credit order",
            "amount": "5000.00",
            "initial_payment_amount": "0.00",
            "business_date": d_today,
            "transaction_time": "11:00",
        },
    )
    assert sale_resp.status_code == 201
    sale_id = sale_resp.json()["id"]

    analytics_resp = client.get("/api/analytics/performance", params={"date": d_today, "range": 7})
    assert analytics_resp.status_code == 200, analytics_resp.text
    analytics = analytics_resp.json()
    assert analytics["selected_day"]["operating_income"] == "13000.00"
    assert analytics["selected_day"]["is_provisional"] is True
    assert analytics["previous_calendar_day"]["operating_income"] == "10000.00"

    vs_prev = analytics["vs_previous_day"]
    assert vs_prev["operating_income"]["absolute_change"] == "3000.00"
    assert vs_prev["operating_income"]["percentage_change"] == "30.00"
    assert vs_prev["cash_sales"]["percentage_change"] == "-20.00"
    assert vs_prev["new_outstanding_credit"] == "5000.00"
    # Expense baseline is 0.00 -> percentage must be suppressed with zero_baseline reason!
    assert vs_prev["operating_expenses"]["percentage_change"] is None
    assert vs_prev["operating_expenses"]["unavailable_reason"] == "zero_baseline"

    # Previous 7 closed days average excludes selected_date and reports sample_size=1
    vs_avg = analytics["vs_previous_7_closed_avg"]
    assert vs_avg["sample_size"] == 1
    assert vs_avg["included_dates"] == [d_yest]

    # Later ETB 2,000 repayment on 2026-12-12 reduces outstanding to ETB 3,000 without generating new sales
    d_next = "2026-12-12"
    client.post(
        f"/api/credit/sales/{sale_id}/repayments",
        headers={"X-CSRF-Token": csrf},
        json={"amount": "2000.00", "payment_method": "cash", "business_date": d_next, "transaction_time": "09:00"},
    )
    an_next_resp = client.get("/api/analytics/performance", params={"date": d_next, "range": 30})
    assert an_next_resp.status_code == 200, an_next_resp.text
    an_next = an_next_resp.json()
    assert an_next["selected_day"]["operating_income"] == "0.00"
    assert an_next["selected_day"]["repayments_received"] == "2000.00"
    assert an_next["selected_day"]["outstanding_credit_eod"] == "3000.00"
    assert len(an_next["series"]) == 30
    # Invalid range returns 422
    assert client.get("/api/analytics/performance", params={"date": d_next, "range": 14}).status_code == 422

    # RC-13 — Missing records day (2026-12-01 has no prior records or history)
    an_empty = client.get("/api/analytics/performance", params={"date": "2026-12-01", "range": 7}).json()
    assert an_empty["previous_calendar_day"]["has_records"] is False
    assert an_empty["vs_previous_day"]["operating_income"]["unavailable_reason"] == "missing_records"
    assert an_empty["vs_previous_7_closed_avg"]["sample_size"] == 0
    assert an_empty["vs_previous_7_closed_avg"]["operating_income"]["unavailable_reason"] == "insufficient_history"

    # Negative baseline net_movement check (2026-12-05 expense-only day -> 2026-12-06 compared against negative baseline)
    client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "operating",
            "type": "expense",
            "amount": "500.00",
            "description": "Rent",
            "category": "Expenses",
            "payment_method": "cash",
            "business_date": "2026-12-05",
            "transaction_time": "09:00",
        },
    )
    client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "operating",
            "type": "income",
            "amount": "200.00",
            "description": "Sale",
            "category": "Sales",
            "payment_method": "cash",
            "business_date": "2026-12-06",
            "transaction_time": "09:00",
        },
    )
    an_neg = client.get("/api/analytics/performance", params={"date": "2026-12-06"}).json()
    assert an_neg["vs_previous_day"]["net_movement"]["baseline"] == "-500.00"
    assert an_neg["vs_previous_day"]["net_movement"]["percentage_change"] is None
    assert an_neg["vs_previous_day"]["net_movement"]["unavailable_reason"] == "negative_baseline"


def test_rc22_csv_exports_unicode_formula_safety_and_minimal_pii(client: TestClient) -> None:
    """Verify RC-22 UTF-8 BOM, Unicode (Amharic/Oromoo), formula neutralization, numeric precision, and PII minimization."""
    csrf = _register(client, "rc22_export@example.com")

    # Seed Amharic + formula-like description + commas/quotes
    client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "operating",
            "type": "income",
            "amount": "1234.56",
            "description": "=SUM(A1:A2) የቡና ሽያጭ, \"Grade A\"",
            "category": "Sales",
            "payment_method": "cash",
            "business_date": "2026-12-20",
            "transaction_time": "10:00",
        },
    )
    cust = client.post(
        "/api/credit/customers",
        headers={"X-CSRF-Token": csrf},
        json={"name": "Chaltu Oromoo", "phone": "+251911999888", "notes": "PRIVATE NOTE"},
    ).json()
    client.post(
        "/api/credit/sales",
        headers={"X-CSRF-Token": csrf},
        json={
            "customer_id": cust["id"],
            "description": "@cmd test ዱቤ",
            "amount": "500.00",
            "initial_payment_amount": "100.00",
            "initial_payment_method": "mobile_money",
            "business_date": "2026-12-20",
            "transaction_time": "11:00",
        },
    )

    tx_csv_resp = client.get("/api/exports/transactions.csv", params={"business_date": "2026-12-20"})
    assert tx_csv_resp.status_code == 200
    assert tx_csv_resp.content.startswith(b"\xef\xbb\xbf")  # UTF-8 BOM
    tx_text = tx_csv_resp.content.decode("utf-8-sig")
    assert "'=SUM(A1:A2)" in tx_text
    assert "'@cmd test ዱቤ" in tx_text
    assert "የቡና ሽያጭ" in tx_text
    assert "1234.56" in tx_text
    assert "500.00" in tx_text

    # Unauthenticated export MUST be denied
    client.cookies.clear()
    assert client.get("/api/exports/transactions.csv").status_code == 401
    assert client.get("/api/exports/credit.csv").status_code == 401

    # Re-login and check credit CSV minimizes PII (excludes phone & notes)
    client.post("/api/auth/login", json={"email": "rc22_export@example.com", "password": "password123"})
    bal_csv = client.get("/api/exports/credit.csv", params={"view": "balances", "as_of": "2026-12-20"}).content.decode("utf-8-sig")
    assert "Chaltu Oromoo" in bal_csv
    assert "400.00" in bal_csv
    assert "+251911999888" not in bal_csv
    assert "PRIVATE NOTE" not in bal_csv

    # Invalid date range returns 422
    bad_range = client.get(
        "/api/exports/transactions.csv",
        params={"start_date": "2026-12-25", "end_date": "2026-12-20"},
    )
    assert bad_range.status_code == 422


def test_rc25_legacy_closing_snapshot_compatibility(db_session: Session) -> None:
    """Verify pre-RC1 closed snapshots without credit_snapshot_version never fabricate credit metrics."""
    user = User(
        full_name="Legacy Owner",
        store_name="Old Shop",
        email="rc25_legacy@example.com",
        password_hash=hash_password("password123"),
    )
    db_session.add(user)
    db_session.flush()

    legacy_closing = DailyClosing(
        user_id=user.id,
        business_date=date(2025, 1, 15),
        status=ClosingStatus.CLOSED.value,
        opening_cash=Decimal("1000.00"),
        counted_cash=Decimal("1500.00"),
        cash_income_snapshot=Decimal("500.00"),
        cash_expenses_snapshot=Decimal("0.00"),
        expected_cash_snapshot=Decimal("1500.00"),
        difference_snapshot=Decimal("0.00"),
        credit_snapshot_version=None,
    )
    db_session.add(legacy_closing)
    db_session.commit()

    resp = get_daily_closing(db_session, user_id=user.id, business_date=date(2025, 1, 15))
    assert resp.status == ClosingStatus.CLOSED
    assert resp.credit_metrics_available is False
    assert resp.expected_cash == Decimal("1500.00")
    assert resp.credit_sales_total == Decimal("0.00")
    assert resp.outstanding_credit_as_of_date == Decimal("0.00")

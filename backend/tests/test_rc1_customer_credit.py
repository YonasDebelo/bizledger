"""Comprehensive PostgreSQL integration tests for Customer Credit (Dubé), repayments, concurrency, and RC-01–RC-25 accounting rules."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, time
from decimal import Decimal
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from app.core.security import hash_password
from app.models.credit import CreditRecordStatus, CreditRepayment, CreditSale, Customer
from app.models.daily_closing import ClosingStatus, DailyClosing
from app.models.transaction import EntryKind, PaymentMethod, Transaction, TransactionStatus, TransactionType
from app.models.user import User
from app.schemas.credit import CreditRepaymentCreate, CreditSaleCreate, CustomerCreate
from app.services.closing_service import close_business_day, get_daily_closing, update_opening_cash
from app.services.credit_service import (
    CreditConflictError,
    create_credit_sale,
    create_customer,
    get_credit_sale,
    record_repayment,
)
from app.services.ledger_service import calculate_daily_summary, calculate_outstanding_credit


def _register(client: TestClient, *, email: str, name: str = "Abebe Merchant", store: str = "Addis Mart") -> tuple[int, str]:
    client.cookies.clear()
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": name,
            "store_name": store,
            "email": email,
            "password": "password123",
        },
    )
    assert resp.status_code == 201, resp.text
    csrf = client.cookies.get("csrf_token")
    assert csrf
    return resp.json()["id"], csrf


def _login(client: TestClient, *, email: str) -> str:
    client.cookies.clear()
    resp = client.post("/api/auth/login", json={"email": email, "password": "password123"})
    assert resp.status_code == 200, resp.text
    csrf = client.cookies.get("csrf_token")
    assert csrf
    return csrf


def _create_tx(client: TestClient, csrf: str, **payload) -> dict:
    resp = client.post("/api/transactions", headers={"X-CSRF-Token": csrf}, json=payload)
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_rc01_to_rc04_standard_merchant_days_and_movements(client: TestClient) -> None:
    """Verify RC-01, RC-02, RC-03, and RC-04 exact cash drawer and operating movement math."""
    _uid, csrf = _register(client, email="rc01_04@example.com")

    # RC-01 — Standard merchant day
    d1 = "2026-12-01"
    assert client.put(f"/api/closings/{d1}/opening-cash", headers={"X-CSRF-Token": csrf}, json={"opening_cash": "1000.00"}).status_code == 200
    _create_tx(client, csrf, entry_kind="operating", type="income", amount="500.00", description="Cash sale", payment_method="cash", business_date=d1, transaction_time="09:00")
    _create_tx(client, csrf, entry_kind="operating", type="expense", amount="100.00", description="Cash expense", payment_method="cash", business_date=d1, transaction_time="10:00")
    _create_tx(client, csrf, entry_kind="operating", type="income", amount="300.00", description="Card sale", payment_method="card", business_date=d1, transaction_time="11:00")
    _create_tx(client, csrf, entry_kind="operating", type="income", amount="200.00", description="MoMo sale", payment_method="mobile_money", business_date=d1, transaction_time="12:00")

    dash1 = client.get("/api/dashboard", params={"date": d1}).json()
    assert dash1["total_income"] == "1000.00"
    assert dash1["total_expenses"] == "100.00"
    assert dash1["net_movement"] == "900.00"

    close1 = client.post(f"/api/closings/{d1}/close", headers={"X-CSRF-Token": csrf}, json={"counted_cash": "1380.00"}).json()
    assert close1["expected_cash"] == "1400.00"
    assert close1["difference"] == "-20.00"
    assert close1["difference_status"] == "shortfall"

    # RC-02 — Physical cash movements
    d2 = "2026-12-02"
    assert client.put(f"/api/closings/{d2}/opening-cash", headers={"X-CSRF-Token": csrf}, json={"opening_cash": "1000.00"}).status_code == 200
    _create_tx(client, csrf, entry_kind="operating", type="income", amount="10000.00", description="Sales", payment_method="cash", business_date=d2, transaction_time="09:00")
    _create_tx(client, csrf, entry_kind="operating", type="expense", amount="2000.00", description="Stock", payment_method="cash", business_date=d2, transaction_time="10:00")
    _create_tx(client, csrf, entry_kind="bank_deposit", amount="5000.00", description="CBE deposit", business_date=d2, transaction_time="14:00")
    _create_tx(client, csrf, entry_kind="owner_withdrawal", amount="1000.00", description="Personal draw", business_date=d2, transaction_time="16:00")

    dash2 = client.get("/api/dashboard", params={"date": d2}).json()
    assert dash2["net_movement"] == "8000.00"
    cl2 = client.get(f"/api/closings/{d2}").json()
    assert cl2["expected_cash"] == "3000.00"
    assert client.post(f"/api/closings/{d2}/close", headers={"X-CSRF-Token": csrf}, json={"counted_cash": "3000.00"}).status_code == 200

    # RC-03 — Offsetting movements remain visible and sum to 0.00
    d3 = "2026-12-03"
    assert client.put(f"/api/closings/{d3}/opening-cash", headers={"X-CSRF-Token": csrf}, json={"opening_cash": "500.00"}).status_code == 200
    _create_tx(client, csrf, entry_kind="owner_contribution", amount="500.00", description="Add float", business_date=d3, transaction_time="08:00")
    _create_tx(client, csrf, entry_kind="bank_deposit", amount="500.00", description="Drop cash", business_date=d3, transaction_time="12:00")
    cl3 = client.get(f"/api/closings/{d3}").json()
    assert cl3["owner_contributions"] == "500.00"
    assert cl3["bank_deposits"] == "500.00"
    assert cl3["net_cash_movements"] == "0.00"
    assert cl3["expected_cash"] == "500.00"
    assert client.post(f"/api/closings/{d3}/close", headers={"X-CSRF-Token": csrf}, json={"counted_cash": "500.00"}).status_code == 200

    # RC-04 — Negative expected cash preserved
    d4 = "2026-12-04"
    assert client.put(f"/api/closings/{d4}/opening-cash", headers={"X-CSRF-Token": csrf}, json={"opening_cash": "100.00"}).status_code == 200
    _create_tx(client, csrf, entry_kind="owner_withdrawal", amount="150.00", description="Draw", business_date=d4, transaction_time="09:00")
    cl4 = client.post(f"/api/closings/{d4}/close", headers={"X-CSRF-Token": csrf}, json={"counted_cash": "0.00"}).json()
    assert cl4["expected_cash"] == "-50.00"
    assert cl4["difference"] == "50.00"
    assert cl4["difference_status"] == "overage"


def test_rc05_to_rc09_rc11_credit_sales_repayments_and_closed_days(client: TestClient) -> None:
    """Verify RC-05, RC-06, RC-07, RC-08, RC-09, and RC-11 including closed-day snapshot immutability."""
    _uid, csrf = _register(client, email="rc05_11@example.com")

    cust_resp = client.post(
        "/api/credit/customers",
        headers={"X-CSRF-Token": csrf},
        json={"name": "Abdi Bekele", "phone": "+251911000111"},
    )
    assert cust_resp.status_code == 201
    cust_id = cust_resp.json()["id"]

    # RC-05 — Fully unpaid credit sale (ETB 5,000, opening ETB 1,000)
    day_a = "2026-12-10"
    client.put(f"/api/closings/{day_a}/opening-cash", headers={"X-CSRF-Token": csrf}, json={"opening_cash": "1000.00"})
    sale_key = str(uuid.uuid4())
    sale_resp = client.post(
        "/api/credit/sales",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": sale_key},
        json={
            "customer_id": cust_id,
            "description": "Cooking oil 5L cartons",
            "amount": "5000.00",
            "initial_payment_amount": "0.00",
            "business_date": day_a,
            "transaction_time": "10:00",
            "due_date": "2026-12-15",
        },
    )
    assert sale_resp.status_code == 201, sale_resp.text
    sale_a = sale_resp.json()
    assert sale_a["original_amount"] == "5000.00"
    assert sale_a["outstanding_amount"] == "5000.00"

    # RC-15 — Same-key lost-response replay returns 200 + Idempotency-Replayed header without duplicate
    replay_sale = client.post(
        "/api/credit/sales",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": sale_key},
        json={
            "customer_id": cust_id,
            "description": "Cooking oil 5L cartons",
            "amount": "5000.00",
            "initial_payment_amount": "0.00",
            "business_date": day_a,
            "transaction_time": "10:00",
            "due_date": "2026-12-15",
        },
    )
    assert replay_sale.status_code == 200
    assert replay_sale.headers.get("Idempotency-Replayed") == "true"
    assert replay_sale.json()["id"] == sale_a["id"]

    # Ordinary transaction edit/delete MUST refuse linked credit rows (409 LINKED_CREDIT_TRANSACTION)
    bad_edit = client.put(
        f"/api/transactions/{sale_a['transaction_id']}",
        headers={"X-CSRF-Token": csrf},
        json={
            "type": "income",
            "description": "Tamper",
            "category": "Sales",
            "amount": "10.00",
            "payment_method": "cash",
            "business_date": day_a,
            "transaction_time": "10:00",
        },
    )
    assert bad_edit.status_code == 409
    assert bad_edit.json()["code"] == "LINKED_CREDIT_TRANSACTION"
    bad_del = client.delete(f"/api/transactions/{sale_a['transaction_id']}", headers={"X-CSRF-Token": csrf})
    assert bad_del.status_code == 409
    assert bad_del.json()["code"] == "LINKED_CREDIT_TRANSACTION"

    dash_a = client.get("/api/dashboard", params={"date": day_a}).json()
    assert dash_a["total_income"] == "5000.00"
    assert dash_a["outstanding_credit_as_of_date"] == "5000.00"
    closed_a = client.post(f"/api/closings/{day_a}/close", headers={"X-CSRF-Token": csrf}, json={"counted_cash": "1000.00"}).json()
    assert closed_a["expected_cash"] == "1000.00"
    assert closed_a["credit_sales_total"] == "5000.00"
    assert closed_a["outstanding_credit_as_of_date"] == "5000.00"

    # RC-07 & RC-11 — Mixed repayments on Day B (closed Day A must stay untouched!)
    day_b = "2026-12-11"
    repay_key = str(uuid.uuid4())
    r1 = client.post(
        f"/api/credit/sales/{sale_a['id']}/repayments",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": repay_key},
        json={"amount": "2000.00", "payment_method": "cash", "business_date": day_b, "transaction_time": "09:30"},
    )
    assert r1.status_code == 201, r1.text
    # Replay repayment idempotently
    r1_replay = client.post(
        f"/api/credit/sales/{sale_a['id']}/repayments",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": repay_key},
        json={"amount": "2000.00", "payment_method": "cash", "business_date": day_b, "transaction_time": "09:30"},
    )
    assert r1_replay.status_code == 200
    assert r1_replay.headers.get("Idempotency-Replayed") == "true"

    r2 = client.post(
        f"/api/credit/sales/{sale_a['id']}/repayments",
        headers={"X-CSRF-Token": csrf},
        json={"amount": "1000.00", "payment_method": "mobile_money", "business_date": day_b, "transaction_time": "11:00"},
    )
    assert r2.status_code == 201

    dash_b = client.get("/api/dashboard", params={"date": day_b}).json()
    assert dash_b["total_income"] == "0.00"
    assert dash_b["credit_repayments_cash"] == "2000.00"
    assert dash_b["credit_repayments_mobile_money"] == "1000.00"
    assert dash_b["total_money_received"] == "3000.00"
    assert dash_b["outstanding_credit_as_of_date"] == "2000.00"

    cl_b = client.get(f"/api/closings/{day_b}").json()
    assert cl_b["opening_cash"] == "1000.00"  # Carried forward from Day A counted_cash
    assert cl_b["expected_cash"] == "3000.00"  # Only cash repayment increases drawer!

    # Verify Day A snapshot and as-of balance are UNCHANGED
    reread_a = client.get(f"/api/closings/{day_a}").json()
    assert reread_a["outstanding_credit_as_of_date"] == "5000.00"
    assert reread_a["expected_cash"] == "1000.00"
    cust_as_of_a = client.get(f"/api/credit/customers/{cust_id}", params={"as_of": day_a}).json()["customer"]
    assert cust_as_of_a["as_of_outstanding"] == "5000.00"
    assert cust_as_of_a["outstanding_balance"] == "2000.00"

    # RC-09 — Excessive repayment (attempt 2,500 against 2,000 remaining)
    excess = client.post(
        f"/api/credit/sales/{sale_a['id']}/repayments",
        headers={"X-CSRF-Token": csrf},
        json={"amount": "2500.00", "payment_method": "cash", "business_date": day_b, "transaction_time": "12:00"},
    )
    assert excess.status_code == 409
    assert excess.json()["code"] == "REPAYMENT_EXCEEDS_BALANCE"

    # RC-08 — Full settlement of remaining ETB 2,000
    settle = client.post(
        f"/api/credit/sales/{sale_a['id']}/repayments",
        headers={"X-CSRF-Token": csrf},
        json={"amount": "2000.00", "payment_method": "card", "business_date": day_b, "transaction_time": "14:00"},
    )
    assert settle.status_code == 201
    after_settle = client.get(f"/api/credit/sales/{sale_a['id']}").json()
    assert after_settle["outstanding_amount"] == "0.00"
    assert after_settle["payment_status"] == "settled"
    # No further ordinary repayment allowed
    extra = client.post(
        f"/api/credit/sales/{sale_a['id']}/repayments",
        headers={"X-CSRF-Token": csrf},
        json={"amount": "1.00", "payment_method": "cash", "business_date": day_b, "transaction_time": "15:00"},
    )
    assert extra.status_code == 409
    assert extra.json()["code"] == "CREDIT_SALE_SETTLED"

    # RC-06 — Partially paid credit sale (ETB 5,000 sale, ETB 2,000 immediate cash)
    day_c = "2026-12-12"
    client.put(f"/api/closings/{day_c}/opening-cash", headers={"X-CSRF-Token": csrf}, json={"opening_cash": "1000.00"})
    sale_c = client.post(
        "/api/credit/sales",
        headers={"X-CSRF-Token": csrf},
        json={
            "customer_id": cust_id,
            "description": "Sugar sacks",
            "amount": "5000.00",
            "initial_payment_amount": "2000.00",
            "initial_payment_method": "cash",
            "business_date": day_c,
            "transaction_time": "09:00",
        },
    ).json()
    assert sale_c["outstanding_amount"] == "3000.00"
    dash_c = client.get("/api/dashboard", params={"date": day_c}).json()
    assert dash_c["total_income"] == "5000.00"
    assert dash_c["total_cash_received"] == "2000.00"
    assert dash_c["outstanding_credit_as_of_date"] == "3000.00"
    cl_c = client.get(f"/api/closings/{day_c}").json()
    assert cl_c["expected_cash"] == "3000.00"

    # Controlled reversal: cannot void sale that has subsequent repayments (sale_a on reopened day would fail)
    # Void initial payment on open day_c cleanly and verify balance restores to 5000 without deleting history
    init_rep_id = sale_c["repayments"][0]["id"]
    void_rep = client.post(
        f"/api/credit/repayments/{init_rep_id}/void",
        headers={"X-CSRF-Token": csrf},
        json={"reason": "Entered by mistake"},
    )
    assert void_rep.status_code == 200
    assert void_rep.json()["status"] == "voided"
    reloaded_c = client.get(f"/api/credit/sales/{sale_c['id']}").json()
    assert reloaded_c["outstanding_amount"] == "5000.00"
    assert len(reloaded_c["repayments"]) == 1  # History preserved!

    # Now void credit sale cleanly (no active subsequent repayments)
    void_sale = client.post(
        f"/api/credit/sales/{sale_c['id']}/void",
        headers={"X-CSRF-Token": csrf},
        json={"reason": "Cancelled order"},
    )
    assert void_sale.status_code == 200
    assert void_sale.json()["status"] == "voided"
    assert client.get("/api/dashboard", params={"date": day_c}).json()["total_income"] == "0.00"


def test_rc10_concurrent_repayments_prevent_overpayment(
    test_session_factory: sessionmaker[Session],
) -> None:
    """RC-10 — Two simultaneous ETB 800 repayments against ETB 1,000 outstanding: exactly one succeeds."""
    setup_db = test_session_factory()
    user_id = None
    sale_id = None
    cust_id = None
    try:
        user = User(
            full_name="Concurrency Owner",
            store_name="Concurrent Store",
            email=f"rc10_{uuid.uuid4().hex[:8]}@example.com",
            password_hash=hash_password("password123"),
        )
        setup_db.add(user)
        setup_db.commit()
        setup_db.refresh(user)
        user_id = user.id

        cust = create_customer(setup_db, user_id=user_id, payload=CustomerCreate(name="Tadesse"))
        cust_id = cust.id
        sale_res = create_credit_sale(
            setup_db,
            user_id=user_id,
            payload=CreditSaleCreate(
                customer_id=cust_id,
                description="Flour bulk",
                amount=Decimal("1000.00"),
                initial_payment_amount=Decimal("0.00"),
                business_date=date(2026, 12, 20),
                transaction_time=time(9, 0),
            ),
        )
        sale_id = sale_res.sale.id
    finally:
        setup_db.close()

    def _attempt(tag: str) -> str:
        db = test_session_factory()
        try:
            record_repayment(
                db,
                user_id=user_id,
                sale_id=sale_id,
                payload=CreditRepaymentCreate(
                    amount=Decimal("800.00"),
                    payment_method=PaymentMethod.CASH,
                    business_date=date(2026, 12, 20),
                    transaction_time=time(11, 0),
                    description=f"Concurrent {tag}",
                ),
            )
            return "ok"
        except CreditConflictError as exc:
            return exc.code
        finally:
            db.close()

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(_attempt, ["A", "B"]))

        assert results.count("ok") == 1, f"Expected exactly 1 success, got {results}"
        assert results.count("REPAYMENT_EXCEEDS_BALANCE") == 1, f"Expected 1 conflict, got {results}"

        verify_db = test_session_factory()
        try:
            final_sale = get_credit_sale(verify_db, user_id=user_id, sale_id=sale_id)
            assert final_sale.outstanding_amount == Decimal("200.00")
            assert final_sale.paid_amount == Decimal("800.00")
            assert calculate_outstanding_credit(verify_db, user_id=user_id) == Decimal("200.00")
        finally:
            verify_db.close()
    finally:
        cleanup_db = test_session_factory()
        try:
            # Clean up committed rows created outside rolled-back fixture
            cleanup_db.execute(text("DELETE FROM credit_idempotency_keys WHERE user_id = :uid"), {"uid": user_id})
            cleanup_db.execute(text("DELETE FROM credit_repayments WHERE user_id = :uid"), {"uid": user_id})
            cleanup_db.execute(text("DELETE FROM credit_sales WHERE user_id = :uid"), {"uid": user_id})
            cleanup_db.execute(text("DELETE FROM customers WHERE user_id = :uid"), {"uid": user_id})
            cleanup_db.execute(text("DELETE FROM transactions WHERE user_id = :uid"), {"uid": user_id})
            cleanup_db.execute(text("DELETE FROM daily_closings WHERE user_id = :uid"), {"uid": user_id})
            cleanup_db.execute(text("DELETE FROM users WHERE id = :uid"), {"uid": user_id})
            cleanup_db.commit()
        finally:
            cleanup_db.close()


def test_rc19_credit_analytics_export_account_isolation(client: TestClient) -> None:
    """RC-19 — Two independent owners cannot access each other's credit, repayments, analytics, or exports."""
    _uid_a, csrf_a = _register(client, email="iso_a@example.com", name="Owner A", store="Store A")
    cust_a = client.post("/api/credit/customers", headers={"X-CSRF-Token": csrf_a}, json={"name": "Secret Customer A", "phone": "+251900000001"}).json()
    sale_a = client.post(
        "/api/credit/sales",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "customer_id": cust_a["id"],
            "description": "Secret Credit A",
            "amount": "2500.00",
            "initial_payment_amount": "500.00",
            "initial_payment_method": "cash",
            "business_date": "2026-12-22",
            "transaction_time": "10:00",
        },
    ).json()

    # Switch to Owner B
    _uid_b, csrf_b = _register(client, email="iso_b@example.com", name="Owner B", store="Store B")
    assert client.get(f"/api/credit/customers/{cust_a['id']}").status_code == 404
    assert client.get(f"/api/credit/sales/{sale_a['id']}").status_code == 404
    assert client.post(
        f"/api/credit/sales/{sale_a['id']}/repayments",
        headers={"X-CSRF-Token": csrf_b},
        json={"amount": "100.00", "payment_method": "cash", "business_date": "2026-12-22", "transaction_time": "11:00"},
    ).status_code == 404
    assert client.post(f"/api/credit/sales/{sale_a['id']}/void", headers={"X-CSRF-Token": csrf_b}, json={}).status_code == 404
    assert client.get("/api/credit/customers").json()["total"] == 0
    assert client.get("/api/credit/summary", params={"date": "2026-12-22"}).json()["total_outstanding_current"] == "0.00"
    assert client.get("/api/analytics/performance", params={"date": "2026-12-22"}).json()["selected_day"]["operating_income"] == "0.00"
    csv_b = client.get("/api/exports/credit.csv", params={"view": "balances"}).text
    assert "Secret Customer A" not in csv_b

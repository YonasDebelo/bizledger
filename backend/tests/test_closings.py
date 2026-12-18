from datetime import date
from decimal import Decimal
import threading
import time as pytime
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from app.core.security import hash_password
from app.models.daily_closing import ClosingStatus, DailyClosing
from app.models.transaction import PaymentMethod, Transaction, TransactionType
from app.models.user import User
from app.schemas.transaction import TransactionCreate
from app.services.closing_service import (
    BusinessDayClosedError,
    close_business_day,
    update_opening_cash,
)
from app.services.transaction_service import create_transaction


def _register_and_get_csrf(client: TestClient, email: str) -> str:
    client.cookies.clear()
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": "Closing Owner",
            "store_name": "Merkato Store",
            "email": email,
            "password": "password123",
        },
    )
    assert resp.status_code == 201
    csrf = client.cookies.get("csrf_token")
    assert csrf
    return csrf


def _add_tx(client: TestClient, csrf: str, **overrides) -> dict:
    payload = {
        "type": "income",
        "description": "Cash sale",
        "category": "Sales",
        "amount": "1000.00",
        "payment_method": "cash",
        "business_date": "2025-05-20",
        "transaction_time": "10:00",
        **overrides,
    }
    resp = client.post("/api/transactions", headers={"X-CSRF-Token": csrf}, json=payload)
    assert resp.status_code == 201
    return resp.json()


def test_first_day_requires_opening_cash_and_allows_editing_while_open(client: TestClient) -> None:
    csrf = _register_and_get_csrf(client, "firstday@example.com")

    initial = client.get("/api/closings/2025-05-20").json()
    assert initial["status"] == "open"
    assert initial["opening_cash_status"] == "first_day"
    assert initial["opening_cash"] is None
    assert initial["expected_cash"] is None

    # Cannot close or save count without opening cash on first day
    close_without_opening = client.post(
        "/api/closings/2025-05-20/close",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "5000.00"},
    )
    assert close_without_opening.status_code == 400

    # Set opening cash and verify editability while open
    set_open = client.put(
        "/api/closings/2025-05-20/opening-cash",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "5000.00"},
    )
    assert set_open.status_code == 200
    assert set_open.json()["opening_cash"] == "5000.00"
    assert set_open.json()["expected_cash"] == "5000.00"

    edit_open = client.put(
        "/api/closings/2025-05-20/opening-cash",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "5500.00"},
    )
    assert edit_open.status_code == 200
    assert edit_open.json()["opening_cash"] == "5500.00"
    assert edit_open.json()["expected_cash"] == "5500.00"


def test_carry_forward_and_skipped_calendar_days(client: TestClient) -> None:
    csrf = _register_and_get_csrf(client, "carry@example.com")

    # Close Friday 2025-05-16 with counted_cash 17400.00
    _add_tx(client, csrf, business_date="2025-05-16", amount="12400.00", payment_method="cash")
    close_fri = client.post(
        "/api/closings/2025-05-16/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "5000.00", "counted_cash": "17400.00"},
    )
    assert close_fri.status_code == 200
    assert close_fri.json()["difference_status"] == "balanced"

    # Skip Saturday (May 17) & Sunday (May 18); Monday May 19 carries forward May 16's counted_cash
    mon = client.get("/api/closings/2025-05-19").json()
    assert mon["opening_cash_status"] == "carried_forward"
    assert mon["carried_from_date"] == "2025-05-16"
    assert mon["opening_cash"] == "17400.00"
    assert mon["expected_cash"] == "17400.00"


def test_previous_day_open_blocks_silent_carry_forward(client: TestClient) -> None:
    csrf = _register_and_get_csrf(client, "openprev@example.com")

    # Day 1 has transactions but is never closed (not even a daily_closings row)
    _add_tx(client, csrf, business_date="2025-05-18", amount="2000.00", payment_method="cash")

    day2 = client.get("/api/closings/2025-05-20").json()
    assert day2["opening_cash_status"] == "previous_day_open"
    assert day2["previous_open_date"] == "2025-05-18"
    assert day2["opening_cash"] is None

    # Attempting to close Day 2 without resolving Day 1 or entering explicit opening_cash fails
    bad_close = client.post(
        "/api/closings/2025-05-20/close",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "1000.00"},
    )
    assert bad_close.status_code == 400

    # Explicit opening cash entry resolves Day 2 cleanly
    explicit_close = client.post(
        "/api/closings/2025-05-20/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "3000.00", "counted_cash": "3000.00"},
    )
    assert explicit_close.status_code == 200
    assert explicit_close.json()["opening_cash"] == "3000.00"


def test_cash_vs_non_cash_overage_shortfall_balanced_and_snapshot(
    client: TestClient,
    db_session: Session,
) -> None:
    csrf = _register_and_get_csrf(client, "reconcile@example.com")
    day = "2025-05-20"

    # Cash: +21500.00 - 8380.00 = +13120.00; Opening 5000.00 -> Expected 18120.00
    # Card & Mobile Money must NOT affect expected physical cash
    _add_tx(client, csrf, business_date=day, type="income", amount="21500.00", payment_method="cash")
    _add_tx(client, csrf, business_date=day, type="expense", amount="8380.00", payment_method="cash", category="Supplies")
    _add_tx(client, csrf, business_date=day, type="income", amount="1650.00", payment_method="card")
    _add_tx(client, csrf, business_date=day, type="expense", amount="300.00", payment_method="card", category="Expenses")
    _add_tx(client, csrf, business_date=day, type="income", amount="2280.00", payment_method="mobile_money")
    _add_tx(client, csrf, business_date=day, type="expense", amount="180.00", payment_method="mobile_money", category="Expenses")

    client.put(
        f"/api/closings/{day}/opening-cash",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "5000.00"},
    )

    # Check Overage draft (+200.00)
    over = client.put(
        f"/api/closings/{day}/counted-cash",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "18320.00"},
    ).json()
    assert over["expected_cash"] == "18120.00"
    assert over["difference"] == "200.00"
    assert over["difference_status"] == "overage"

    # Close with Shortfall (-720.00)
    closed = client.post(
        f"/api/closings/{day}/close",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "17400.00"},
    ).json()
    assert closed["status"] == "closed"
    assert closed["opening_cash"] == "5000.00"
    assert closed["cash_income"] == "21500.00"
    assert closed["cash_expenses"] == "8380.00"
    assert closed["expected_cash"] == "18120.00"
    assert closed["counted_cash"] == "17400.00"
    assert closed["difference"] == "-720.00"
    assert closed["difference_status"] == "shortfall"
    assert closed["card_income"] == "1650.00"
    assert closed["card_expenses"] == "300.00"
    assert closed["mobile_money_income"] == "2280.00"
    assert closed["mobile_money_expenses"] == "180.00"
    assert closed["digital_income"] == "3930.00"
    assert closed["digital_expenses"] == "480.00"
    assert closed["closed_at"] is not None

    # Verify DB snapshot columns directly
    row = db_session.scalar(select(DailyClosing).where(DailyClosing.business_date == date(2025, 5, 20)))
    assert row is not None
    assert row.expected_cash_snapshot == Decimal("18120.00")
    assert row.difference_snapshot == Decimal("-720.00")
    assert row.card_income_snapshot == Decimal("1650.00")
    assert row.mobile_money_income_snapshot == Decimal("2280.00")


def test_empty_business_day_can_be_closed_balanced(client: TestClient) -> None:
    csrf = _register_and_get_csrf(client, "emptyclose@example.com")

    closed = client.post(
        "/api/closings/2025-05-20/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "1000.00", "counted_cash": "1000.00"},
    )
    assert closed.status_code == 200
    body = closed.json()
    assert body["cash_income"] == "0.00"
    assert body["cash_expenses"] == "0.00"
    assert body["expected_cash"] == "1000.00"
    assert body["difference"] == "0.00"
    assert body["difference_status"] == "balanced"


def test_closed_day_rejects_all_mutations_and_explicit_reopen_allows_reclosing(
    client: TestClient,
) -> None:
    csrf = _register_and_get_csrf(client, "locking@example.com")
    day = "2025-05-20"
    tx = _add_tx(client, csrf, business_date=day, amount="1000.00", payment_method="cash")
    tx_other_day = _add_tx(client, csrf, business_date="2025-05-21", amount="500.00", payment_method="cash")

    close_resp = client.post(
        f"/api/closings/{day}/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "2000.00", "counted_cash": "3000.00"},
    )
    assert close_resp.status_code == 200

    # Transaction create/edit/delete on closed day rejected with 409
    assert (
        client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf},
            json={
                "type": "income",
                "description": "Blocked",
                "category": "Sales",
                "amount": "100.00",
                "payment_method": "cash",
                "business_date": day,
                "transaction_time": "12:00",
            },
        ).status_code
        == 409
    )
    assert (
        client.put(
            f"/api/transactions/{tx['id']}",
            headers={"X-CSRF-Token": csrf},
            json={
                "type": "income",
                "description": "Blocked edit",
                "category": "Sales",
                "amount": "1500.00",
                "payment_method": "cash",
                "business_date": day,
                "transaction_time": "10:00",
            },
        ).status_code
        == 409
    )
    # Moving a transaction OUT of closed day or INTO closed day also rejected with 409
    assert (
        client.put(
            f"/api/transactions/{tx['id']}",
            headers={"X-CSRF-Token": csrf},
            json={
                "type": "income",
                "description": "Move out",
                "category": "Sales",
                "amount": "1000.00",
                "payment_method": "cash",
                "business_date": "2025-05-21",
                "transaction_time": "10:00",
            },
        ).status_code
        == 409
    )
    assert (
        client.put(
            f"/api/transactions/{tx_other_day['id']}",
            headers={"X-CSRF-Token": csrf},
            json={
                "type": "income",
                "description": "Move in",
                "category": "Sales",
                "amount": "500.00",
                "payment_method": "cash",
                "business_date": day,
                "transaction_time": "10:00",
            },
        ).status_code
        == 409
    )
    assert (
        client.delete(
            f"/api/transactions/{tx['id']}",
            headers={"X-CSRF-Token": csrf},
        ).status_code
        == 409
    )

    # Opening cash, counted cash, and re-close rejected with 409 while closed
    assert (
        client.put(
            f"/api/closings/{day}/opening-cash",
            headers={"X-CSRF-Token": csrf},
            json={"opening_cash": "9999.00"},
        ).status_code
        == 409
    )
    assert (
        client.put(
            f"/api/closings/{day}/counted-cash",
            headers={"X-CSRF-Token": csrf},
            json={"counted_cash": "9999.00"},
        ).status_code
        == 409
    )
    assert (
        client.post(
            f"/api/closings/{day}/close",
            headers={"X-CSRF-Token": csrf},
            json={"counted_cash": "3000.00"},
        ).status_code
        == 409
    )

    # Explicit reopen transitions back to open and permits corrections
    reopened = client.post(
        f"/api/closings/{day}/reopen",
        headers={"X-CSRF-Token": csrf},
    )
    assert reopened.status_code == 200
    assert reopened.json()["status"] == "open"
    assert reopened.json()["closed_at"] is None

    # Reopening an already-open day returns 409
    assert (
        client.post(
            f"/api/closings/{day}/reopen",
            headers={"X-CSRF-Token": csrf},
        ).status_code
        == 409
    )

    # Add missed cash income (+500.00) and re-close -> snapshot recalculated (expected 3500.00)
    _add_tx(client, csrf, business_date=day, amount="500.00", payment_method="cash")
    reclosed = client.post(
        f"/api/closings/{day}/close",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "3500.00"},
    )
    assert reclosed.status_code == 200
    assert reclosed.json()["status"] == "closed"
    assert reclosed.json()["cash_income"] == "1500.00"
    assert reclosed.json()["expected_cash"] == "3500.00"
    assert reclosed.json()["difference"] == "0.00"


def test_cross_user_isolation_on_closings(client: TestClient) -> None:
    csrf_a = _register_and_get_csrf(client, "close_a@example.com")
    client.post(
        "/api/closings/2025-05-20/close",
        headers={"X-CSRF-Token": csrf_a},
        json={"opening_cash": "5000.00", "counted_cash": "5000.00"},
    )

    csrf_b = _register_and_get_csrf(client, "close_b@example.com")
    b_day = client.get("/api/closings/2025-05-20").json()
    assert b_day["status"] == "open"
    assert b_day["opening_cash_status"] == "first_day"
    assert b_day["opening_cash"] is None

    # User B cannot reopen User A's closed day
    assert (
        client.post(
            "/api/closings/2025-05-20/reopen",
            headers={"X-CSRF-Token": csrf_b},
        ).status_code
        == 409
    )


def test_rollback_when_close_commit_fails(client: TestClient, db_session: Session, monkeypatch) -> None:
    csrf = _register_and_get_csrf(client, "rollback@example.com")
    _add_tx(client, csrf, business_date="2025-05-20", amount="500.00", payment_method="cash")

    real_commit = db_session.commit

    def _boom():
        raise SQLAlchemyError("simulated commit failure")

    monkeypatch.setattr(db_session, "commit", _boom)
    with pytest.raises(SQLAlchemyError):
        close_business_day(
            db_session,
            user_id=db_session.scalar(select(User.id).where(User.email == "rollback@example.com")),
            business_date=date(2025, 5, 20),
            counted_cash=Decimal("1500.00"),
            opening_cash=Decimal("1000.00"),
        )

    monkeypatch.setattr(db_session, "commit", real_commit)
    after = client.get("/api/closings/2025-05-20").json()
    assert after["status"] == "open"
    assert after["closed_at"] is None


def test_concurrent_close_and_transaction_mutation_with_real_pg_locks(
    test_session_factory: sessionmaker[Session],
) -> None:
    """
    Exercise real multi-connection PostgreSQL row-level locking:
      1. Two simultaneous first-time row creations on (user_id, business_date) serialize cleanly.
      2. Simultaneous close + transaction creation serializes via User FOR UPDATE so
         transaction mutation sees the committed closed status and rejects with BusinessDayClosedError.
    """
    setup_db = test_session_factory()
    user = User(
        full_name="Concurrency User",
        store_name="Lock Store",
        email=f"concurrency-lock-test-{uuid4().hex}@example.com",
        password_hash=hash_password("password123"),
    )
    setup_db.add(user)
    setup_db.commit()
    setup_db.refresh(user)
    user_id = user.id
    setup_db.close()

    try:
        # Scenario 1: Concurrent first-creation of daily_closings row for 2025-05-19
        bdate_create = date(2025, 5, 19)
        barrier1 = threading.Barrier(2)
        results1: list[str] = []

        def _worker_set_opening(amount: Decimal):
            db = test_session_factory()
            try:
                barrier1.wait(timeout=5)
                res = update_opening_cash(
                    db,
                    user_id=user_id,
                    business_date=bdate_create,
                    opening_cash=amount,
                )
                results1.append(f"ok:{res.opening_cash}")
            except Exception as exc:  # noqa: BLE001
                results1.append(f"err:{type(exc).__name__}")
            finally:
                db.close()

        t1 = threading.Thread(target=_worker_set_opening, args=(Decimal("1000.00"),))
        t2 = threading.Thread(target=_worker_set_opening, args=(Decimal("1500.00"),))
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)
        assert len(results1) == 2
        assert all(r.startswith("ok:") for r in results1)

        # Scenario 2: Session A holds User lock and closes 2025-05-20 while Session B tries to add a tx
        bdate_race = date(2025, 5, 20)
        lock_acquired = threading.Event()
        outcomes: dict[str, str] = {}

        def _closer():
            db = test_session_factory()
            try:
                # Acquire lock explicitly, pause briefly so creator queues behind lock, then close
                db.execute(select(User.id).where(User.id == user_id).with_for_update()).one()
                lock_acquired.set()
                pytime.sleep(0.25)
                close_business_day(
                    db,
                    user_id=user_id,
                    business_date=bdate_race,
                    counted_cash=Decimal("1000.00"),
                    opening_cash=Decimal("1000.00"),
                )
                outcomes["closer"] = "closed"
            finally:
                db.close()

        def _creator():
            assert lock_acquired.wait(timeout=5)
            db = test_session_factory()
            try:
                create_transaction(
                    db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        type=TransactionType.INCOME,
                        description="Concurrent sale",
                        category="Sales",
                        amount=Decimal("250.00"),
                        payment_method=PaymentMethod.CASH,
                        business_date=bdate_race,
                        transaction_time=pytime.strftime("%H:%M"),
                    ),
                )
                outcomes["creator"] = "created"
            except BusinessDayClosedError:
                outcomes["creator"] = "rejected_409"
            finally:
                db.close()

        tc = threading.Thread(target=_closer)
        tx_t = threading.Thread(target=_creator)
        tc.start()
        tx_t.start()
        tc.join(timeout=10)
        tx_t.join(timeout=10)

        assert outcomes["closer"] == "closed"
        assert outcomes["creator"] == "rejected_409"

        # Scenario 3: Creator holds lock first & commits cash sale, closer queues and includes it
        bdate_race2 = date(2025, 5, 21)
        tx_lock_acquired = threading.Event()
        outcomes2: dict[str, str] = {}

        def _creator_first():
            db = test_session_factory()
            try:
                db.execute(select(User.id).where(User.id == user_id).with_for_update()).one()
                tx_lock_acquired.set()
                pytime.sleep(0.25)
                create_transaction(
                    db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        type=TransactionType.INCOME,
                        description="Committed before close",
                        category="Sales",
                        amount=Decimal("250.00"),
                        payment_method=PaymentMethod.CASH,
                        business_date=bdate_race2,
                        transaction_time=pytime.strftime("%H:%M"),
                    ),
                )
                outcomes2["creator"] = "created"
            finally:
                db.close()

        def _closer_second():
            assert tx_lock_acquired.wait(timeout=5)
            db = test_session_factory()
            try:
                res = close_business_day(
                    db,
                    user_id=user_id,
                    business_date=bdate_race2,
                    counted_cash=Decimal("1250.00"),
                    opening_cash=Decimal("1000.00"),
                )
                outcomes2["closer_cash_income"] = str(res.cash_income)
                outcomes2["closer_expected"] = str(res.expected_cash)
                outcomes2["closer_diff"] = str(res.difference)
            finally:
                db.close()

        t_c1 = threading.Thread(target=_creator_first)
        t_c2 = threading.Thread(target=_closer_second)
        t_c1.start()
        t_c2.start()
        t_c1.join(timeout=10)
        t_c2.join(timeout=10)

        assert outcomes2["creator"] == "created"
        assert outcomes2["closer_cash_income"] == "250.00"
        assert outcomes2["closer_expected"] == "1250.00"
        assert outcomes2["closer_diff"] == "0.00"
    finally:
        cleanup_db = test_session_factory()
        target = cleanup_db.get(User, user_id)
        if target is not None:
            cleanup_db.delete(target)
            cleanup_db.commit()
        cleanup_db.close()


def test_opening_balance_provenance_transitions_from_carried_forward_to_set(
    client: TestClient,
) -> None:
    csrf = _register_and_get_csrf(client, "provenance@example.com")

    day1 = "2025-05-20"
    day2 = "2025-05-21"

    close_day1 = client.post(
        f"/api/closings/{day1}/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "4000.00", "counted_cash": "5000.00"},
    )
    assert close_day1.status_code == 200
    assert close_day1.json()["opening_cash_status"] == "set"

    get_day2_initial = client.get(f"/api/closings/{day2}")
    assert get_day2_initial.status_code == 200
    initial_data = get_day2_initial.json()
    assert initial_data["opening_cash_status"] == "carried_forward"
    assert initial_data["carried_from_date"] == day1
    assert initial_data["opening_cash"] == "5000.00"
    assert initial_data["opening_cash_mismatch"] is False

    # Persisting Day 2 (e.g. saving counted cash) converts provenance to 'set'
    save_day2 = client.put(
        f"/api/closings/{day2}/counted-cash",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "5000.00"},
    )
    assert save_day2.status_code == 200
    saved_data = save_day2.json()
    assert saved_data["opening_cash_status"] == "set"
    assert saved_data["carried_from_date"] is None
    assert saved_data["opening_cash"] == "5000.00"
    assert saved_data["opening_cash_mismatch"] is False

    reload_day2 = client.get(f"/api/closings/{day2}")
    assert reload_day2.status_code == 200
    assert reload_day2.json()["opening_cash_status"] == "set"
    assert reload_day2.json()["carried_from_date"] is None
    assert reload_day2.json()["opening_cash"] == "5000.00"


def test_reopening_prior_day_preserves_downstream_opening_cash_and_flags_nonblocking_mismatch(
    client: TestClient,
) -> None:
    csrf = _register_and_get_csrf(client, "advisory@example.com")

    day_a = "2025-05-20"
    day_b = "2025-05-21"
    day_c = "2025-05-22"

    assert (
        client.post(
            f"/api/closings/{day_a}/close",
            headers={"X-CSRF-Token": csrf},
            json={"opening_cash": "7000.00", "counted_cash": "7200.00"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/closings/{day_b}/close",
            headers={"X-CSRF-Token": csrf},
            json={"counted_cash": "7200.00"},
        ).status_code
        == 200
    )
    _add_tx(client, csrf, business_date=day_c, amount="100.00")
    assert (
        client.post(
            f"/api/closings/{day_c}/close",
            headers={"X-CSRF-Token": csrf},
            json={"counted_cash": "7300.00"},
        ).status_code
        == 200
    )

    # Reopen Day A, correct counted cash to 7500.00, and re-close Day A
    assert (
        client.post(f"/api/closings/{day_a}/reopen", headers={"X-CSRF-Token": csrf}).status_code
        == 200
    )
    reclose_a = client.post(
        f"/api/closings/{day_a}/close",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "7500.00"},
    )
    assert reclose_a.status_code == 200

    # Day B keeps historical 7200.00 opening balance and reports non-blocking mismatch advisory
    get_b = client.get(f"/api/closings/{day_b}")
    assert get_b.status_code == 200
    b_data = get_b.json()
    assert b_data["opening_cash"] == "7200.00"
    assert b_data["opening_cash_status"] == "set"
    assert b_data["opening_cash_mismatch"] is True
    assert b_data["prior_closed_date"] == day_a
    assert b_data["prior_closed_counted_cash"] == "7500.00"

    # Day C retains its historical 7200.00 opening balance (matching Day B's 7200.00 counted cash)
    get_c = client.get(f"/api/closings/{day_c}")
    assert get_c.status_code == 200
    c_data = get_c.json()
    assert c_data["opening_cash"] == "7200.00"
    assert c_data["opening_cash_mismatch"] is False

    # Reopening Day B does not block editing or closing even while mismatch exists
    reopen_b = client.post(
        f"/api/closings/{day_b}/reopen", headers={"X-CSRF-Token": csrf}
    )
    assert reopen_b.status_code == 200
    assert reopen_b.json()["opening_cash_mismatch"] is True

    reclose_b = client.post(
        f"/api/closings/{day_b}/close",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "7250.00"},
    )
    assert reclose_b.status_code == 200
    reclosed_b_data = reclose_b.json()
    assert reclosed_b_data["status"] == "closed"
    assert reclosed_b_data["opening_cash"] == "7200.00"
    assert reclosed_b_data["opening_cash_mismatch"] is True
    assert reclosed_b_data["prior_closed_counted_cash"] == "7500.00"

"""Comprehensive regression suite for non-operating cash movements (Assignment 05B.2)."""

from datetime import date, time
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import threading
import time as pytime
import uuid

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import get_db
from app.core.security import hash_password
from app.main import app
from app.models.daily_closing import ClosingStatus, DailyClosing
from app.models.transaction import (
    EntryKind,
    PaymentMethod,
    Transaction,
    TransactionStatus,
    TransactionType,
)
from app.models.transaction_idempotency import TransactionIdempotencyKey
from app.models.user import User
from app.schemas.transaction import TransactionCreate
from app.services.closing_service import BusinessDayClosedError, close_business_day
from app.services.transaction_service import (
    IdempotencyPayloadMismatchError,
    compute_transaction_request_hash,
    create_transaction_with_idempotency,
)

_BACKEND_DIR = Path(__file__).resolve().parent.parent


def _register_user(
    client: TestClient,
    email: str,
    full_name: str = "Cash Flow Owner",
    store_name: str = "Abay Store",
) -> tuple[int, str]:
    client.cookies.clear()
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": full_name,
            "store_name": store_name,
            "email": email,
            "password": "password123",
        },
    )
    assert resp.status_code == 201
    csrf = client.cookies.get("csrf_token")
    assert csrf
    return resp.json()["id"], csrf


def _post_entry(client: TestClient, csrf: str, payload: dict, key: str | None = None):
    headers = {"X-CSRF-Token": csrf}
    if key is not None:
        headers["Idempotency-Key"] = key
    return client.post("/api/transactions", headers=headers, json=payload)


# ---------------------------------------------------------------------------
# Section 8: Mandatory Numerical Acceptance Scenarios A-D
# ---------------------------------------------------------------------------


def test_acceptance_scenario_a_bank_deposit_and_owner_withdrawal(client: TestClient) -> None:
    _, csrf = _register_user(client, "scenario_a@example.com")
    day = "2025-06-01"

    assert _post_entry(
        client,
        csrf,
        {
            "entry_kind": "operating",
            "type": "income",
            "amount": "10000.00",
            "description": "Cash sales",
            "category": "Sales",
            "payment_method": "cash",
            "business_date": day,
            "transaction_time": "10:00",
        },
    ).status_code == 201
    assert _post_entry(
        client,
        csrf,
        {
            "entry_kind": "operating",
            "type": "expense",
            "amount": "2000.00",
            "description": "Shop rent cash",
            "category": "Expenses",
            "payment_method": "cash",
            "business_date": day,
            "transaction_time": "11:00",
        },
    ).status_code == 201
    assert _post_entry(
        client,
        csrf,
        {
            "entry_kind": "bank_deposit",
            "amount": "5000.00",
            "description": "CBE deposit",
            "business_date": day,
            "transaction_time": "15:00",
        },
    ).status_code == 201
    assert _post_entry(
        client,
        csrf,
        {
            "entry_kind": "owner_withdrawal",
            "amount": "1000.00",
            "description": "Owner personal draw",
            "business_date": day,
            "transaction_time": "16:00",
        },
    ).status_code == 201

    dash = client.get("/api/dashboard", params={"date": day}).json()
    assert dash["total_income"] == "10000.00"
    assert dash["total_expenses"] == "2000.00"
    assert dash["net_movement"] == "8000.00"
    assert dash["net_cash_movements"] == "-6000.00"
    assert dash["net_drawer_movement"] == "2000.00"
    assert dash["bank_deposits"] == "5000.00"
    assert dash["owner_withdrawals"] == "1000.00"
    assert dash["transaction_count"] == 4

    closed = client.post(
        f"/api/closings/{day}/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "1000.00", "counted_cash": "3000.00"},
    )
    assert closed.status_code == 200
    c = closed.json()
    assert c["cash_income"] == "10000.00"
    assert c["cash_expenses"] == "2000.00"
    assert c["bank_deposits"] == "5000.00"
    assert c["owner_withdrawals"] == "1000.00"
    assert c["net_cash_movements"] == "-6000.00"
    assert c["net_drawer_movement"] == "2000.00"
    assert c["expected_cash"] == "3000.00"
    assert c["difference"] == "0.00"
    assert c["difference_status"] == "balanced"


def test_acceptance_scenario_b_inflows_with_mobile_money_income(client: TestClient) -> None:
    _, csrf = _register_user(client, "scenario_b@example.com")
    day = "2025-06-02"

    for payload in (
        {
            "entry_kind": "owner_contribution",
            "amount": "2000.00",
            "description": "Owner capital top-up",
            "business_date": day,
            "transaction_time": "08:30",
        },
        {
            "entry_kind": "bank_withdrawal",
            "amount": "1000.00",
            "description": "Bank change withdrawal",
            "business_date": day,
            "transaction_time": "09:00",
        },
        {
            "entry_kind": "operating",
            "type": "income",
            "amount": "3000.00",
            "description": "Telebirr sales",
            "category": "Sales",
            "payment_method": "mobile_money",
            "business_date": day,
            "transaction_time": "12:00",
        },
        {
            "entry_kind": "operating",
            "type": "expense",
            "amount": "500.00",
            "description": "Supplies cash",
            "category": "Supplies",
            "payment_method": "cash",
            "business_date": day,
            "transaction_time": "14:00",
        },
    ):
        assert _post_entry(client, csrf, payload).status_code == 201

    dash = client.get("/api/dashboard", params={"date": day}).json()
    assert dash["total_income"] == "3000.00"
    assert dash["total_expenses"] == "500.00"
    assert dash["net_movement"] == "2500.00"
    assert dash["net_cash_movements"] == "3000.00"
    assert dash["net_drawer_movement"] == "2500.00"
    assert dash["mobile_money_income"] == "3000.00"

    closed = client.post(
        f"/api/closings/{day}/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "500.00", "counted_cash": "3000.00"},
    )
    assert closed.status_code == 200
    c = closed.json()
    assert c["net_cash_movements"] == "3000.00"
    assert c["net_drawer_movement"] == "2500.00"
    assert c["expected_cash"] == "3000.00"
    assert c["difference"] == "0.00"


def test_acceptance_scenario_c_offsetting_movements_remain_individually_visible(
    client: TestClient,
) -> None:
    _, csrf = _register_user(client, "scenario_c@example.com")
    day = "2025-06-03"

    assert _post_entry(
        client,
        csrf,
        {
            "entry_kind": "bank_deposit",
            "amount": "500.00",
            "description": "Morning bank deposit",
            "business_date": day,
            "transaction_time": "09:00",
        },
    ).status_code == 201
    assert _post_entry(
        client,
        csrf,
        {
            "entry_kind": "owner_contribution",
            "amount": "500.00",
            "description": "Owner float top-up",
            "business_date": day,
            "transaction_time": "10:00",
        },
    ).status_code == 201

    dash = client.get("/api/dashboard", params={"date": day}).json()
    assert dash["total_income"] == "0.00"
    assert dash["total_expenses"] == "0.00"
    assert dash["bank_deposits"] == "500.00"
    assert dash["owner_contributions"] == "500.00"
    assert dash["net_cash_movements"] == "0.00"
    assert dash["net_drawer_movement"] == "0.00"
    assert dash["transaction_count"] == 2

    closed = client.post(
        f"/api/closings/{day}/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "1000.00", "counted_cash": "1000.00"},
    ).json()
    assert closed["bank_deposits"] == "500.00"
    assert closed["owner_contributions"] == "500.00"
    assert closed["net_cash_movements"] == "0.00"
    assert closed["expected_cash"] == "1000.00"
    assert closed["difference"] == "0.00"


def test_acceptance_scenario_d_negative_expected_cash_unclamped(client: TestClient) -> None:
    _, csrf = _register_user(client, "scenario_d@example.com")
    day = "2025-06-04"

    assert _post_entry(
        client,
        csrf,
        {
            "entry_kind": "owner_withdrawal",
            "amount": "150.00",
            "description": "Urgent personal draw",
            "business_date": day,
            "transaction_time": "13:00",
        },
    ).status_code == 201

    assert (
        client.put(
            f"/api/closings/{day}/opening-cash",
            headers={"X-CSRF-Token": csrf},
            json={"opening_cash": "100.00"},
        ).json()["expected_cash"]
        == "-50.00"
    )

    closed = client.post(
        f"/api/closings/{day}/close",
        headers={"X-CSRF-Token": csrf},
        json={"counted_cash": "0.00"},
    ).json()
    assert closed["expected_cash"] == "-50.00"
    assert closed["difference"] == "50.00"
    assert closed["difference_status"] == "overage"
    assert closed["owner_withdrawals"] == "150.00"


# ---------------------------------------------------------------------------
# Section 9 A-C: Validation rules & PostgreSQL check constraints
# ---------------------------------------------------------------------------


def test_classification_validation_and_direct_db_constraints(
    client: TestClient,
    db_session: Session,
) -> None:
    user_id, csrf = _register_user(client, "rules_check@example.com")
    day = "2025-06-05"

    # A. All 4 valid movement kinds default payment_method/type/category cleanly
    for kind, expected_type in (
        ("bank_deposit", "cash_out"),
        ("bank_withdrawal", "cash_in"),
        ("owner_withdrawal", "cash_out"),
        ("owner_contribution", "cash_in"),
    ):
        resp = _post_entry(
            client,
            csrf,
            {
                "entry_kind": kind,
                "amount": "250.00",
                "description": f"Valid {kind}",
                "business_date": day,
                "transaction_time": "10:00",
            },
        )
        assert resp.status_code == 201
        body = resp.json()
        assert body["entry_kind"] == kind
        assert body["type"] == expected_type
        assert body["payment_method"] == "cash"
        assert body["category"] == "Cash movement"

    # B. Contradictory combinations & invalid payment methods rejected with 422
    invalid_payloads = [
        {"entry_kind": "bank_deposit", "payment_method": "card", "amount": "10.00", "description": "Bad", "business_date": day, "transaction_time": "10:00"},
        {"entry_kind": "bank_withdrawal", "payment_method": "mobile_money", "amount": "10.00", "description": "Bad", "business_date": day, "transaction_time": "10:00"},
        {"entry_kind": "bank_deposit", "type": "cash_in", "amount": "10.00", "description": "Bad", "business_date": day, "transaction_time": "10:00"},
        {"entry_kind": "owner_contribution", "type": "income", "amount": "10.00", "description": "Bad", "business_date": day, "transaction_time": "10:00"},
        {"entry_kind": "owner_withdrawal", "type": "expense", "amount": "10.00", "description": "Bad", "business_date": day, "transaction_time": "10:00"},
        {"entry_kind": "operating", "type": "cash_in", "payment_method": "cash", "amount": "10.00", "description": "Bad", "business_date": day, "transaction_time": "10:00"},
        {"entry_kind": "operating", "type": "income", "payment_method": "cash", "amount": "0.00", "description": "Zero", "business_date": day, "transaction_time": "10:00"},
        {"entry_kind": "bank_deposit", "amount": "-50.00", "description": "Negative", "business_date": day, "transaction_time": "10:00"},
    ]
    for bad in invalid_payloads:
        assert _post_entry(client, csrf, bad).status_code == 422

    # C. Direct DB inserts violating check constraints are rejected by PostgreSQL
    bad_sql_cases = [
        ("bad_kind", "cash_out", "cash", "10.00"),
        ("bank_deposit", "cash_in", "cash", "10.00"),
        ("bank_deposit", "cash_out", "card", "10.00"),
        ("operating", "cash_in", "cash", "10.00"),
        ("bank_deposit", "cash_out", "cash", "-10.00"),
    ]
    for kind, tx_type, method, amt in bad_sql_cases:
        with pytest.raises(IntegrityError):
            db_session.execute(
                text(
                    "INSERT INTO transactions (user_id, business_date, transaction_time, entry_kind, type, amount, description, category, payment_method, status) "
                    "VALUES (:uid, '2025-06-05', '10:00:00', :kind, :tx_type, :amt, 'SQL Check', 'Cash movement', :method, 'Completed')"
                ),
                {"uid": user_id, "kind": kind, "tx_type": tx_type, "amt": Decimal(amt), "method": method},
            )
            db_session.flush()
        db_session.rollback()


# ---------------------------------------------------------------------------
# Section 9 D-F & W: Hash compatibility + real Alembic upgrade/downgrade tests
# ---------------------------------------------------------------------------


def test_operating_request_hash_matches_independent_pre_migration_reference() -> None:
    """Prove operating TransactionCreate computes the exact 7-field SHA-256 digest from pre-05B."""
    reference_json = json.dumps(
        {
            "amount": "125.50",
            "business_date": "2025-05-20",
            "category": "Sales",
            "description": "Pre-05B Coffee",
            "payment_method": "cash",
            "transaction_time": "09:15:30.123456",
            "type": "income",
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    expected_digest = hashlib.sha256(reference_json).hexdigest()

    schema_obj = TransactionCreate(
        type=TransactionType.INCOME,
        amount=Decimal("125.50"),
        description="Pre-05B Coffee",
        category="Sales",
        payment_method=PaymentMethod.CASH,
        business_date=date(2025, 5, 20),
        transaction_time=time(9, 15, 30, 123456),
    )
    assert compute_transaction_request_hash(schema_obj) == expected_digest

    # Default omitted vs explicit entry_kind="operating" produces identical digest
    explicit_op = TransactionCreate(
        entry_kind=EntryKind.OPERATING,
        type=TransactionType.INCOME,
        amount=Decimal("125.50"),
        description="Pre-05B Coffee",
        category="Sales",
        payment_method=PaymentMethod.CASH,
        business_date=date(2025, 5, 20),
        transaction_time=time(9, 15, 30, 123456),
    )
    assert compute_transaction_request_hash(explicit_op) == expected_digest

    # Omitted vs explicit movement defaults produce identical canonical digest
    mv_omitted = TransactionCreate(
        entry_kind=EntryKind.BANK_DEPOSIT,
        amount=Decimal("500"),
        description="Deposit",
        business_date=date(2025, 5, 20),
        transaction_time=time(14, 0),
    )
    mv_explicit = TransactionCreate(
        entry_kind=EntryKind.BANK_DEPOSIT,
        type=TransactionType.CASH_OUT,
        payment_method=PaymentMethod.CASH,
        category="Cash movement",
        amount=Decimal("500.00"),
        description="Deposit",
        business_date=date(2025, 5, 20),
        transaction_time=time(14, 0, 0),
    )
    assert compute_transaction_request_hash(mv_omitted) == compute_transaction_request_hash(mv_explicit)


def test_real_upgrade_from_populated_c8f4a21d9e3b_and_downgrade_refusal(
    test_engine,
) -> None:
    """
    Create a disposable isolated database on the test PostgreSQL server, populate it at
    pre-05B revision c8f4a21d9e3b (including keyed operating transaction & closed closing),
    upgrade to d9a7b3c4e1f2, verify historical preservation + replay, and verify protected
    downgrade refusal when movement records or snapshots exist.
    """
    base_url = test_engine.url
    disposable_db_name = f"bizledger_mig_{uuid.uuid4().hex[:8]}"
    admin_url = base_url.set(database="postgres")
    mig_url = base_url.set(database=disposable_db_name)

    admin_engine = create_engine(admin_url, isolation_level="AUTOCOMMIT")
    mig_engine = create_engine(mig_url)
    SessionMig = sessionmaker(autocommit=False, autoflush=False, bind=mig_engine)

    with admin_engine.connect() as admin_conn:
        admin_conn.execute(text(f'CREATE DATABASE "{disposable_db_name}"'))

    alembic_cfg = Config(str(_BACKEND_DIR / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))

    try:
        # 1. Bring disposable DB up to c8f4a21d9e3b
        with mig_engine.connect() as conn:
            alembic_cfg.attributes["connection"] = conn
            command.upgrade(alembic_cfg, "c8f4a21d9e3b")
            conn.commit()

        # 2. Seed pre-migration operating transaction, idempotency key, and historical closed day
        pre_key = uuid.uuid4()
        pre_hash = hashlib.sha256(
            json.dumps(
                {
                    "amount": "500.00",
                    "business_date": "2025-05-10",
                    "category": "Sales",
                    "description": "Legacy Sale",
                    "payment_method": "cash",
                    "transaction_time": "10:00:00.000000",
                    "type": "income",
                },
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()

        with SessionMig() as db:
            uid = db.execute(
                text(
                    "INSERT INTO users (full_name, store_name, email, password_hash) "
                    "VALUES ('Mig Owner', 'Mig Store', 'mig@example.com', :ph) RETURNING id"
                ),
                {"ph": hash_password("password123")},
            ).scalar_one()
            tx_id = db.execute(
                text(
                    "INSERT INTO transactions (user_id, business_date, transaction_time, type, amount, description, category, payment_method, status) "
                    "VALUES (:uid, '2025-05-10', '10:00:00', 'income', 500.00, 'Legacy Sale', 'Sales', 'cash', 'Completed') RETURNING id"
                ),
                {"uid": uid},
            ).scalar_one()
            db.execute(
                text(
                    "INSERT INTO transaction_idempotency_keys (user_id, idempotency_key, request_hash, transaction_id) "
                    "VALUES (:uid, :k, :h, :tid)"
                ),
                {"uid": uid, "k": pre_key, "h": pre_hash, "tid": tx_id},
            )
            db.execute(
                text(
                    "INSERT INTO daily_closings (user_id, business_date, status, opening_cash, counted_cash, "
                    "cash_income_snapshot, cash_expenses_snapshot, expected_cash_snapshot, difference_snapshot, closed_at) "
                    "VALUES (:uid, '2025-05-10', 'closed', 100.00, 600.00, 500.00, 0.00, 600.00, 0.00, now())"
                ),
                {"uid": uid},
            )
            db.commit()

        # 3. Upgrade disposable DB to head (d9a7b3c4e1f2)
        with mig_engine.connect() as conn:
            alembic_cfg.attributes["connection"] = conn
            command.upgrade(alembic_cfg, "head")
            conn.commit()

        # 4. Verify historical rows & pre-migration keyed replay through TestClient
        def _override_mig_db():
            s = SessionMig()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db] = _override_mig_db
        try:
            with TestClient(app) as mig_client:
                assert (
                    mig_client.post(
                        "/api/auth/login",
                        json={"email": "mig@example.com", "password": "password123"},
                    ).status_code
                    == 200
                )
                csrf = mig_client.cookies.get("csrf_token")
                assert csrf

                # Historical operating replay returns 200 + Idempotency-Replayed: true
                replay = _post_entry(
                    mig_client,
                    csrf,
                    {
                        "type": "income",
                        "amount": "500.00",
                        "description": "Legacy Sale",
                        "category": "Sales",
                        "payment_method": "cash",
                        "business_date": "2025-05-10",
                        "transaction_time": "10:00:00",
                    },
                    key=str(pre_key),
                )
                assert replay.status_code == 200
                assert replay.headers.get("Idempotency-Replayed") == "true"
                assert replay.json()["id"] == tx_id
                assert replay.json()["entry_kind"] == "operating"

                # Historical closed day preserves exact snapshot & 0.00 movement snapshots
                closed_hist = mig_client.get("/api/closings/2025-05-10").json()
                assert closed_hist["expected_cash"] == "600.00"
                assert closed_hist["difference"] == "0.00"
                assert closed_hist["bank_deposits"] == "0.00"
                assert closed_hist["owner_withdrawals"] == "0.00"

                # Insert a cash movement -> downgrade must refuse!
                mv_resp = _post_entry(
                    mig_client,
                    csrf,
                    {
                        "entry_kind": "bank_deposit",
                        "amount": "300.00",
                        "description": "Refuse test",
                        "business_date": "2025-05-11",
                        "transaction_time": "11:00",
                    },
                )
                assert mv_resp.status_code == 201
                mv_id = mv_resp.json()["id"]
        finally:
            app.dependency_overrides.clear()

        with mig_engine.connect() as conn:
            alembic_cfg.attributes["connection"] = conn
            with pytest.raises(RuntimeError, match="non-operating cash movement"):
                command.downgrade(alembic_cfg, "c8f4a21d9e3b")
            conn.rollback()

        # Also test downgrade refusal when only closing movement snapshots exist
        with SessionMig() as db:
            db.execute(text("DELETE FROM transactions WHERE id = :id"), {"id": mv_id})
            db.execute(
                text(
                    "INSERT INTO daily_closings (user_id, business_date, status, opening_cash, counted_cash, "
                    "cash_income_snapshot, cash_expenses_snapshot, bank_deposits_snapshot, expected_cash_snapshot, difference_snapshot, closed_at) "
                    "VALUES (:uid, '2025-05-11', 'closed', 600.00, 300.00, 0.00, 0.00, 300.00, 300.00, 0.00, now())"
                ),
                {"uid": uid},
            )
            db.commit()

        with mig_engine.connect() as conn:
            alembic_cfg.attributes["connection"] = conn
            with pytest.raises(RuntimeError, match="cash-movement snapshot data"):
                command.downgrade(alembic_cfg, "c8f4a21d9e3b")
            conn.rollback()

        # Clear movement snapshot row -> clean downgrade and re-upgrade succeed
        with SessionMig() as db:
            db.execute(text("DELETE FROM daily_closings WHERE business_date = '2025-05-11'"))
            db.commit()

        with mig_engine.connect() as conn:
            alembic_cfg.attributes["connection"] = conn
            command.downgrade(alembic_cfg, "c8f4a21d9e3b")
            command.upgrade(alembic_cfg, "head")
            conn.commit()
    finally:
        mig_engine.dispose()
        with admin_engine.connect() as admin_conn:
            admin_conn.execute(
                text(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = :dn AND pid <> pg_backend_pid()"
                ),
                {"dn": disposable_db_name},
            )
            admin_conn.execute(text(f'DROP DATABASE IF EXISTS "{disposable_db_name}"'))
        admin_engine.dispose()


# ---------------------------------------------------------------------------
# Section 9 G-L, P-X: Edit, Idempotency, Isolation, Closings, Filters, Status
# ---------------------------------------------------------------------------


def test_editing_conversions_legacy_omit_and_closed_day_guards(client: TestClient) -> None:
    _, csrf = _register_user(client, "edit_rules@example.com")
    open_day = "2025-06-10"
    closed_day = "2025-06-09"

    # Close closed_day
    assert (
        client.post(
            f"/api/closings/{closed_day}/close",
            headers={"X-CSRF-Token": csrf},
            json={"opening_cash": "0.00", "counted_cash": "0.00"},
        ).status_code
        == 200
    )

    # Create bank_deposit
    mv = _post_entry(
        client,
        csrf,
        {
            "entry_kind": "bank_deposit",
            "amount": "500.00",
            "description": "Morning drop",
            "business_date": open_day,
            "transaction_time": "09:00",
        },
    ).json()
    mv_id = mv["id"]

    # I. Legacy edit omitting entry_kind on bank_deposit preserves classification when compatible
    keep_mv = client.put(
        f"/api/transactions/{mv_id}",
        headers={"X-CSRF-Token": csrf},
        json={
            "type": "cash_out",
            "amount": "650.00",
            "description": "Morning drop edited",
            "payment_method": "cash",
            "business_date": open_day,
            "transaction_time": "09:15",
        },
    )
    assert keep_mv.status_code == 200
    assert keep_mv.json()["entry_kind"] == "bank_deposit"
    assert keep_mv.json()["category"] == "Cash movement"

    # Legacy edit omitting entry_kind with incompatible expense/card is rejected (422)
    bad_omit = client.put(
        f"/api/transactions/{mv_id}",
        headers={"X-CSRF-Token": csrf},
        json={
            "type": "expense",
            "amount": "650.00",
            "description": "Attempt silent reclassify",
            "category": "Expenses",
            "payment_method": "card",
            "business_date": open_day,
            "transaction_time": "09:15",
        },
    )
    assert bad_omit.status_code == 422

    # Cross-date move into closed_day rejected with 409 BUSINESS_DAY_CLOSED
    cross_closed = client.put(
        f"/api/transactions/{mv_id}",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "bank_deposit",
            "amount": "650.00",
            "description": "Move to closed day",
            "business_date": closed_day,
            "transaction_time": "09:15",
        },
    )
    assert cross_closed.status_code == 409
    assert cross_closed.json()["code"] == "BUSINESS_DAY_CLOSED"

    # H. Explicit conversion bank_deposit -> operating -> back to owner_withdrawal
    to_op = client.put(
        f"/api/transactions/{mv_id}",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "operating",
            "type": "expense",
            "amount": "650.00",
            "description": "Actually supplier expense",
            "category": "Supplies",
            "payment_method": "mobile_money",
            "business_date": open_day,
            "transaction_time": "09:15",
        },
    )
    assert to_op.status_code == 200
    assert to_op.json()["entry_kind"] == "operating"
    assert to_op.json()["type"] == "expense"

    to_mv = client.put(
        f"/api/transactions/{mv_id}",
        headers={"X-CSRF-Token": csrf},
        json={
            "entry_kind": "owner_withdrawal",
            "amount": "650.00",
            "description": "Actually owner draw",
            "business_date": open_day,
            "transaction_time": "09:15",
        },
    )
    assert to_mv.status_code == 200
    assert to_mv.json()["entry_kind"] == "owner_withdrawal"
    assert to_mv.json()["type"] == "cash_out"
    assert to_mv.json()["category"] == "Cash movement"

    # Delete cleanly
    assert (
        client.delete(f"/api/transactions/{mv_id}", headers={"X-CSRF-Token": csrf}).status_code
        == 204
    )
    assert client.get(f"/api/transactions/{mv_id}").status_code == 404


def test_movement_idempotency_defaults_conflicts_identical_replay_and_isolation(
    client: TestClient,
) -> None:
    _, csrf_a = _register_user(client, "mv_idem_a@example.com")
    day = "2025-06-11"
    shared_key = str(uuid.uuid4())

    # J. Omitted defaults -> 201; explicit normalized defaults with same key -> 200 replay
    first = _post_entry(
        client,
        csrf_a,
        {
            "entry_kind": "bank_deposit",
            "amount": "1200.5",
            "description": "Deposit #1",
            "business_date": day,
            "transaction_time": "10:00",
        },
        key=shared_key,
    )
    assert first.status_code == 201
    replay = _post_entry(
        client,
        csrf_a,
        {
            "entry_kind": "bank_deposit",
            "type": "cash_out",
            "payment_method": "cash",
            "category": "Cash movement",
            "amount": "1200.50",
            "description": "Deposit #1",
            "business_date": day,
            "transaction_time": "10:00:00",
        },
        key=shared_key,
    )
    assert replay.status_code == 200
    assert replay.headers.get("Idempotency-Replayed") == "true"
    assert replay.json()["id"] == first.json()["id"]

    # K. Different classification with same key -> 409 IDEMPOTENCY_PAYLOAD_MISMATCH
    mismatch = _post_entry(
        client,
        csrf_a,
        {
            "entry_kind": "owner_withdrawal",
            "amount": "1200.50",
            "description": "Deposit #1",
            "business_date": day,
            "transaction_time": "10:00",
        },
        key=shared_key,
    )
    assert mismatch.status_code == 409
    assert mismatch.json()["code"] == "IDEMPOTENCY_PAYLOAD_MISMATCH"

    # L. Second intentional identical movement with different key -> 201
    second = _post_entry(
        client,
        csrf_a,
        {
            "entry_kind": "bank_deposit",
            "amount": "1200.50",
            "description": "Deposit #1",
            "business_date": day,
            "transaction_time": "10:00",
        },
        key=str(uuid.uuid4()),
    )
    assert second.status_code == 201
    assert second.json()["id"] != first.json()["id"]
    assert client.get("/api/dashboard", params={"date": day}).json()["bank_deposits"] == "2401.00"

    # Replay after close
    assert (
        client.post(
            f"/api/closings/{day}/close",
            headers={"X-CSRF-Token": csrf_a},
            json={"opening_cash": "3000.00", "counted_cash": "599.00"},
        ).status_code
        == 200
    )
    assert (
        _post_entry(
            client,
            csrf_a,
            {
                "entry_kind": "bank_deposit",
                "amount": "1200.50",
                "description": "Deposit #1",
                "business_date": day,
                "transaction_time": "10:00",
            },
            key=shared_key,
        ).status_code
        == 200
    )
    # New movement on closed day rejected with 409 BUSINESS_DAY_CLOSED
    blocked_new = _post_entry(
        client,
        csrf_a,
        {
            "entry_kind": "bank_deposit",
            "amount": "100.00",
            "description": "Closed drop",
            "business_date": day,
            "transaction_time": "11:00",
        },
        key=str(uuid.uuid4()),
    )
    assert blocked_new.status_code == 409
    assert blocked_new.json()["code"] == "BUSINESS_DAY_CLOSED"

    # P. Different user using same shared_key is completely isolated
    _, csrf_b = _register_user(client, "mv_idem_b@example.com")
    user_b_mv = _post_entry(
        client,
        csrf_b,
        {
            "entry_kind": "owner_contribution",
            "amount": "900.00",
            "description": "User B float",
            "business_date": day,
            "transaction_time": "09:00",
        },
        key=shared_key,
    )
    assert user_b_mv.status_code == 201
    assert user_b_mv.json()["id"] != first.json()["id"]
    assert client.get(f"/api/transactions/{first.json()['id']}").status_code == 404


def test_filters_pagination_closing_reopen_carry_forward_and_pending_exclusion(
    client: TestClient,
    db_session: Session,
) -> None:
    user_id, csrf = _register_user(client, "filters_closing@example.com")
    day1 = "2025-06-15"
    day2 = "2025-06-16"

    _post_entry(client, csrf, {"entry_kind": "operating", "type": "income", "amount": "500.00", "description": "Cash Sale", "category": "Sales", "payment_method": "cash", "business_date": day1, "transaction_time": "09:00"})
    _post_entry(client, csrf, {"entry_kind": "operating", "type": "expense", "amount": "100.00", "description": "Card Fee", "category": "Expenses", "payment_method": "card", "business_date": day1, "transaction_time": "10:00"})
    _post_entry(client, csrf, {"entry_kind": "bank_deposit", "amount": "200.00", "description": "CBE Bank Deposit", "business_date": day1, "transaction_time": "11:00"})
    _post_entry(client, csrf, {"entry_kind": "owner_contribution", "amount": "150.00", "description": "Owner Float", "business_date": day1, "transaction_time": "12:00"})

    # X. Direct Pending and Failed movements must be excluded from all totals & counts
    for st in (TransactionStatus.PENDING.value, TransactionStatus.FAILED.value):
        db_session.execute(
            text(
                "INSERT INTO transactions (user_id, business_date, transaction_time, entry_kind, type, amount, description, category, payment_method, status) "
                "VALUES (:uid, :bdate, '13:00:00', 'bank_deposit', 'cash_out', 9999.00, 'Excluded', 'Cash movement', 'cash', :st)"
            ),
            {"uid": user_id, "bdate": day1, "st": st},
        )
    db_session.commit()

    # T. Combined filtering + pagination
    all_day1 = client.get("/api/transactions", params={"business_date": day1, "page_size": 2, "page": 1}).json()
    assert all_day1["total"] == 6
    assert all_day1["total_pages"] == 3

    mv_only = client.get("/api/transactions", params={"business_date": day1, "entry_scope": "cash_movement"}).json()
    assert mv_only["total"] == 4
    op_only = client.get("/api/transactions", params={"business_date": day1, "entry_scope": "operating"}).json()
    assert op_only["total"] == 2
    dep_search = client.get("/api/transactions", params={"business_date": day1, "entry_kind": "bank_deposit", "search": "CBE"}).json()
    assert dep_search["total"] == 1

    # Q, S, U, V: Parity + closing snapshots + reopen/reclose + carry forward
    # Expected = Opening(1000) + CashIn(500) - CashExp(0) + OwnerContrib(150) - BankDep(200) = 1450.00
    dash = client.get("/api/dashboard", params={"date": day1}).json()
    open_closing = client.get(f"/api/closings/{day1}").json()
    assert dash["bank_deposits"] == open_closing["bank_deposits"] == "200.00"
    assert dash["owner_contributions"] == open_closing["owner_contributions"] == "150.00"
    assert dash["net_cash_movements"] == open_closing["net_cash_movements"] == "-50.00"
    assert dash["net_drawer_movement"] == open_closing["net_drawer_movement"] == "450.00"
    assert dash["transaction_count"] == 4  # Completed only (Pending/Failed excluded)

    closed = client.post(
        f"/api/closings/{day1}/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "1000.00", "counted_cash": "1450.00"},
    ).json()
    assert closed["expected_cash"] == "1450.00"
    assert closed["difference"] == "0.00"

    # Carry-forward to day2
    day2_open = client.get(f"/api/closings/{day2}").json()
    assert day2_open["opening_cash_status"] == "carried_forward"
    assert day2_open["opening_cash"] == "1450.00"

    # Reopen day1, add withdrawal of 50.00, reclose -> snapshot updates to expected 1400.00
    assert (
        client.post(f"/api/closings/{day1}/reopen", headers={"X-CSRF-Token": csrf}).status_code
        == 200
    )
    assert (
        _post_entry(
            client,
            csrf,
            {
                "entry_kind": "owner_withdrawal",
                "amount": "50.00",
                "description": "Added after reopen",
                "business_date": day1,
                "transaction_time": "17:00",
            },
        ).status_code
        == 201
    )
    reclosed = client.post(
        f"/api/closings/{day1}/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "1000.00", "counted_cash": "1400.00"},
    ).json()
    assert reclosed["owner_withdrawals"] == "50.00"
    assert reclosed["expected_cash"] == "1400.00"
    assert reclosed["difference"] == "0.00"


def test_real_postgresql_movement_concurrency_races_and_mid_write_rollback(
    test_session_factory: sessionmaker[Session],
) -> None:
    """Prove concurrent identical movements, movement-vs-closing races, and mid-write rollback."""
    seed_db = test_session_factory()
    user = User(
        full_name="Race Owner",
        store_name="Race Store",
        email=f"mv-race-{uuid.uuid4().hex}@example.com",
        password_hash=hash_password("password123"),
    )
    seed_db.add(user)
    seed_db.commit()
    seed_db.refresh(user)
    user_id = user.id
    seed_db.close()

    day = date(2025, 6, 20)
    try:
        # M. Concurrent identical bank deposits with same key -> exactly 1 created, 1 replayed
        barrier = threading.Barrier(2)
        results: list[tuple[int, bool]] = []
        lock = threading.Lock()
        key = uuid.uuid4()

        def _worker():
            db = test_session_factory()
            try:
                barrier.wait(timeout=5)
                res = create_transaction_with_idempotency(
                    db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        entry_kind=EntryKind.BANK_DEPOSIT,
                        amount=Decimal("999999999.99"),
                        description="Large concurrent drop",
                        business_date=day,
                        transaction_time=time(14, 0),
                    ),
                    idempotency_key=key,
                )
                with lock:
                    results.append((res.transaction.id, res.replayed))
            finally:
                db.close()

        t1 = threading.Thread(target=_worker)
        t2 = threading.Thread(target=_worker)
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)
        assert len(results) == 2
        assert {r[0] for r in results} == {results[0][0]}
        assert sorted(r[1] for r in results) == [False, True]

        # O. Mid-write rollback after Transaction flush before key insert -> zero partial records
        fail_key = uuid.uuid4()
        work_db = test_session_factory()
        real_add = work_db.add

        def _fail_key_add(instance):
            if isinstance(instance, TransactionIdempotencyKey):
                raise RuntimeError("mid-write failure")
            return real_add(instance)

        work_db.add = _fail_key_add
        try:
            with pytest.raises(RuntimeError, match="mid-write failure"):
                create_transaction_with_idempotency(
                    work_db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        entry_kind=EntryKind.OWNER_CONTRIBUTION,
                        amount=Decimal("250.00"),
                        description="Rollback contrib",
                        business_date=day,
                        transaction_time=time(15, 0),
                    ),
                    idempotency_key=fail_key,
                )
        finally:
            work_db.close()

        # Verify retry succeeds cleanly once
        retry_db = test_session_factory()
        try:
            ok_res = create_transaction_with_idempotency(
                retry_db,
                user_id=user_id,
                payload=TransactionCreate(
                    entry_kind=EntryKind.OWNER_CONTRIBUTION,
                    amount=Decimal("250.00"),
                    description="Rollback contrib",
                    business_date=day,
                    transaction_time=time(15, 0),
                ),
                idempotency_key=fail_key,
            )
            assert ok_res.replayed is False
        finally:
            retry_db.close()

        # N. Race: closing day commits first vs movement creation
        close_first_day = date(2025, 6, 21)
        ready = threading.Event()
        outcome: dict[str, str] = {}

        def _close_first():
            db = test_session_factory()
            try:
                ready.set()
                close_business_day(
                    db,
                    user_id=user_id,
                    business_date=close_first_day,
                    counted_cash=Decimal("100.00"),
                    opening_cash=Decimal("100.00"),
                )
                outcome["close"] = "closed"
            finally:
                db.close()

        def _move_after():
            assert ready.wait(timeout=5)
            pytime.sleep(0.15)
            db = test_session_factory()
            try:
                create_transaction_with_idempotency(
                    db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        entry_kind=EntryKind.OWNER_WITHDRAWAL,
                        amount=Decimal("50.00"),
                        description="Late draw",
                        business_date=close_first_day,
                        transaction_time=time(18, 0),
                    ),
                    idempotency_key=uuid.uuid4(),
                )
            except BusinessDayClosedError:
                outcome["move"] = "blocked_closed"
            finally:
                db.close()

        tc = threading.Thread(target=_close_first)
        tm = threading.Thread(target=_move_after)
        tc.start()
        tm.start()
        tc.join(timeout=10)
        tm.join(timeout=10)
        assert outcome == {"close": "closed", "move": "blocked_closed"}

        # Reverse race order: movement holds User lock first, close blocks and captures movement
        move_first_day = date(2025, 6, 22)
        mv_lock = threading.Event()
        rev_outcome: dict[str, str] = {}

        def _move_first():
            db = test_session_factory()
            try:
                from sqlalchemy import select as sa_select
                db.execute(sa_select(User.id).where(User.id == user_id).with_for_update()).one()
                mv_lock.set()
                pytime.sleep(0.25)
                create_transaction_with_idempotency(
                    db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        entry_kind=EntryKind.OWNER_CONTRIBUTION,
                        amount=Decimal("200.00"),
                        description="First contrib",
                        business_date=move_first_day,
                        transaction_time=time(10, 0),
                    ),
                    idempotency_key=uuid.uuid4(),
                )
                rev_outcome["move"] = "created"
            finally:
                db.close()

        def _close_second():
            assert mv_lock.wait(timeout=5)
            db = test_session_factory()
            try:
                res = close_business_day(
                    db,
                    user_id=user_id,
                    business_date=move_first_day,
                    counted_cash=Decimal("300.00"),
                    opening_cash=Decimal("100.00"),
                )
                rev_outcome["expected"] = str(res.expected_cash)
                rev_outcome["diff"] = str(res.difference)
            finally:
                db.close()

        tm2 = threading.Thread(target=_move_first)
        tc2 = threading.Thread(target=_close_second)
        tm2.start()
        tc2.start()
        tm2.join(timeout=10)
        tc2.join(timeout=10)
        assert rev_outcome == {"move": "created", "expected": "300.00", "diff": "0.00"}
    finally:
        cleanup_db = test_session_factory()
        target = cleanup_db.get(User, user_id)
        if target is not None:
            cleanup_db.delete(target)
            cleanup_db.commit()
        cleanup_db.close()

from datetime import date, time
from decimal import Decimal
import threading
import time as pytime
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import CheckConstraint, Index, UniqueConstraint, select
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from app.core.database import get_db
from app.core.security import hash_password
from app.main import app
from app.models.transaction import PaymentMethod, Transaction, TransactionType
from app.models.transaction_idempotency import TransactionIdempotencyKey
from app.models.user import User
from app.schemas.transaction import TransactionCreate
from app.services.closing_service import BusinessDayClosedError, close_business_day
from app.services.transaction_service import (
    IdempotencyDeletedTransactionError,
    IdempotencyPayloadMismatchError,
    compute_transaction_request_hash,
    create_transaction_with_idempotency,
)


def _register_user(
    client: TestClient,
    email: str,
    full_name: str = "Idem Owner",
    store_name: str = "Idem Store",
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


def _base_payload(**overrides) -> dict:
    payload = {
        "type": "income",
        "description": "Cash sale - Invoice #2001",
        "category": "Sales",
        "amount": "1250.50",
        "payment_method": "cash",
        "business_date": "2025-05-20",
        "transaction_time": "11:32:00",
    }
    payload.update(overrides)
    return payload


def _make_schema_payload(**overrides) -> TransactionCreate:
    return TransactionCreate(**_base_payload(**overrides))


def test_idempotency_model_schema_constraints_and_absence_of_excluded_columns() -> None:
    table = TransactionIdempotencyKey.__table__
    cols = set(table.c.keys())
    assert cols == {
        "id",
        "user_id",
        "idempotency_key",
        "request_hash",
        "transaction_id",
        "created_at",
    }
    for forbidden in ("response_payload", "response_status", "expires_at"):
        assert forbidden not in cols

    assert isinstance(table.c.idempotency_key.type, PG_UUID)
    assert table.c.user_id.nullable is False
    assert table.c.transaction_id.nullable is True

    unique_names = {
        c.name for c in table.constraints if isinstance(c, UniqueConstraint)
    }
    assert "uq_transaction_idempotency_keys_user_key" in unique_names

    check_names = {
        c.name for c in table.constraints if isinstance(c, CheckConstraint)
    }
    assert "ck_transaction_idempotency_keys_request_hash_len" in check_names

    index_names = {idx.name for idx in table.indexes if isinstance(idx, Index)}
    assert "ix_transaction_idempotency_keys_transaction_id" in index_names


def test_sequential_identical_retries_and_lost_response_replay(
    client: TestClient,
    db_session: Session,
) -> None:
    user_id, csrf = _register_user(client, "idem_seq@example.com")
    key = str(uuid.uuid4())
    payload = _base_payload()

    first = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
        json=payload,
    )
    assert first.status_code == 201
    assert "idempotency-replayed" not in {k.lower() for k in first.headers.keys()}
    first_body = first.json()

    # Simulate client lost response after commit and re-sent identical request
    replay = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
        json=payload,
    )
    assert replay.status_code == 200
    assert replay.headers.get("Idempotency-Replayed") == "true"
    assert replay.json()["id"] == first_body["id"]
    assert replay.json()["amount"] == "1250.50"

    tx_rows = list(db_session.scalars(select(Transaction).where(Transaction.user_id == user_id)).all())
    key_rows = list(
        db_session.scalars(
            select(TransactionIdempotencyKey).where(TransactionIdempotencyKey.user_id == user_id)
        ).all()
    )
    assert len(tx_rows) == 1
    assert len(key_rows) == 1
    assert key_rows[0].transaction_id == first_body["id"]


def test_equivalent_validated_payloads_and_fractional_time_precision(
    client: TestClient,
    db_session: Session,
) -> None:
    user_id, csrf = _register_user(client, "idem_norm@example.com")
    key_equiv = str(uuid.uuid4())

    first = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_equiv},
        json={
            "type": "income",
            "description": "Cash sale - Invoice #2001",
            "category": "Sales",
            "amount": "1250.5",
            "payment_method": "cash",
            "business_date": "2025-05-20",
            "transaction_time": "11:32",
        },
    )
    assert first.status_code == 201

    # Equivalent decimal, time, whitespace, and key ordering -> replay
    replay = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_equiv},
        json={
            "transaction_time": "11:32:00.000000",
            "business_date": "2025-05-20",
            "payment_method": "cash",
            "amount": "1250.50",
            "category": "  Sales  ",
            "description": "  Cash sale - Invoice #2001  ",
            "type": "income",
        },
    )
    assert replay.status_code == 200
    assert replay.headers.get("Idempotency-Replayed") == "true"
    assert replay.json()["id"] == first.json()["id"]

    # Fractional seconds are preserved in storage, serialization, and hash comparison
    key_frac = str(uuid.uuid4())
    frac_resp = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_frac},
        json=_base_payload(transaction_time="11:32:00.123456"),
    )
    assert frac_resp.status_code == 201
    assert frac_resp.json()["transaction_time"] == "11:32:00.123456"

    # Reusing key_frac without the fractional seconds must conflict (not silently match)
    frac_mismatch = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_frac},
        json=_base_payload(transaction_time="11:32:00"),
    )
    assert frac_mismatch.status_code == 409

    # Timezone-aware transaction_time must be rejected consistently at validation
    for tz_time in ("11:32:00Z", "11:32:00+03:00"):
        tz_resp = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": str(uuid.uuid4())},
            json=_base_payload(transaction_time=tz_time),
        )
        assert tz_resp.status_code == 422

    # Hash equivalence check for fractional zero padding
    assert compute_transaction_request_hash(
        _make_schema_payload(transaction_time="11:32:00.123")
    ) == compute_transaction_request_hash(
        _make_schema_payload(transaction_time="11:32:00.123000")
    )
    assert len(
        list(db_session.scalars(select(Transaction).where(Transaction.user_id == user_id)).all())
    ) == 2


def test_changed_payload_conflicts_on_every_business_field(client: TestClient) -> None:
    _user_id, csrf = _register_user(client, "idem_fields@example.com")
    key = str(uuid.uuid4())

    first = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
        json=_base_payload(),
    )
    assert first.status_code == 201

    mutations = [
        {"type": "expense"},
        {"description": "Different description"},
        {"category": "Supplies"},
        {"amount": "1250.51"},
        {"payment_method": "card"},
        {"business_date": "2025-05-21"},
        {"transaction_time": "11:33:00"},
        {"transaction_time": "11:32:00.000001"},
    ]
    for override in mutations:
        conflict = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
            json=_base_payload(**override),
        )
        assert conflict.status_code == 409
        assert "different transaction payload" in conflict.json()["detail"].lower()


def test_invalid_repeated_and_missing_idempotency_headers(client: TestClient) -> None:
    _user_id, csrf = _register_user(client, "idem_headers@example.com")
    payload = _base_payload()

    # Missing header preserves legacy non-idempotent creation
    r1 = client.post("/api/transactions", headers={"X-CSRF-Token": csrf}, json=payload)
    r2 = client.post("/api/transactions", headers={"X-CSRF-Token": csrf}, json=payload)
    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r1.json()["id"] != r2.json()["id"]

    # Invalid, empty, non-UUIDv4, and repeated headers -> 400
    invalid_values = [
        "",
        "   ",
        "not-a-uuid",
        str(uuid.uuid4()).replace("-", ""),  # non-hyphenated
        str(uuid.uuid1()),  # UUIDv1
        str(uuid.uuid5(uuid.NAMESPACE_DNS, "bizledger")),  # UUIDv5
        "00000000-0000-0000-0000-000000000000",  # nil UUID
        f"{uuid.uuid4()}, {uuid.uuid4()}",  # comma-folded repeated header
    ]
    for bad in invalid_values:
        resp = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": bad},
            json=payload,
        )
        assert resp.status_code == 400

    # Explicit repeated HTTP headers
    rep_resp = client.post(
        "/api/transactions",
        headers=[
            ("X-CSRF-Token", csrf),
            ("Idempotency-Key", str(uuid.uuid4())),
            ("Idempotency-Key", str(uuid.uuid4())),
        ],
        json=payload,
    )
    assert rep_resp.status_code == 400
    assert "repeated" in rep_resp.json()["detail"].lower()


def test_different_owners_isolated_and_auth_csrf_enforced_on_replay(
    client: TestClient,
) -> None:
    shared_key = str(uuid.uuid4())
    payload = _base_payload()

    _uid_a, csrf_a = _register_user(client, "idem_a@example.com", "Owner A", "Store A")
    created_a = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf_a, "Idempotency-Key": shared_key},
        json=payload,
    )
    assert created_a.status_code == 201

    # Missing CSRF on replay -> 403
    no_csrf = client.post(
        "/api/transactions",
        headers={"Idempotency-Key": shared_key},
        json=payload,
    )
    assert no_csrf.status_code == 403

    # Register User B and use the exact same key -> isolated independent 201 creation
    _uid_b, csrf_b = _register_user(client, "idem_b@example.com", "Owner B", "Store B")
    created_b = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf_b, "Idempotency-Key": shared_key},
        json=payload,
    )
    assert created_b.status_code == 201
    assert created_b.json()["id"] != created_a.json()["id"]

    # Unauthenticated replay -> 401
    client.cookies.clear()
    unauth = client.post(
        "/api/transactions",
        headers={"Idempotency-Key": shared_key},
        json=payload,
    )
    assert unauth.status_code == 401


def test_rollback_after_first_insert_leaves_no_partial_state_and_retry_succeeds(
    client: TestClient,
    db_session: Session,
    monkeypatch,
) -> None:
    user_id, csrf = _register_user(client, "idem_rollback@example.com")
    key = str(uuid.uuid4())
    payload = _base_payload()

    real_commit = db_session.commit

    def _boom():
        raise SQLAlchemyError("simulated commit failure after tx flush")

    monkeypatch.setattr(db_session, "commit", _boom)
    with pytest.raises(SQLAlchemyError):
        create_transaction_with_idempotency(
            db_session,
            user_id=user_id,
            payload=_make_schema_payload(),
            idempotency_key=uuid.UUID(key),
        )
    monkeypatch.setattr(db_session, "commit", real_commit)

    # Neither transactions nor idempotency keys may exist after rollback
    assert (
        db_session.scalar(select(Transaction).where(Transaction.user_id == user_id))
        is None
    )
    assert (
        db_session.scalar(
            select(TransactionIdempotencyKey).where(TransactionIdempotencyKey.user_id == user_id)
        )
        is None
    )

    # Retrying with the same key now succeeds as a fresh 201 creation
    retried = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
        json=payload,
    )
    assert retried.status_code == 201


def test_unrelated_integrity_error_is_not_misclassified_as_replay(
    db_session: Session,
) -> None:
    user = User(
        full_name="Integrity User",
        store_name="Integrity Store",
        email=f"integrity-{uuid.uuid4().hex}@example.com",
        password_hash=hash_password("password123"),
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)

    # Construct a TransactionCreate with positive amount, then violate DB CHECK amount > 0
    bad_payload = _make_schema_payload()
    bad_payload.amount = Decimal("-5.00")

    with pytest.raises(IntegrityError):
        create_transaction_with_idempotency(
            db_session,
            user_id=user.id,
            payload=bad_payload,
            idempotency_key=uuid.uuid4(),
        )


def test_replay_after_edit_delete_day_closing_and_totals(
    client: TestClient,
    db_session: Session,
) -> None:
    user_id, csrf = _register_user(client, "idem_lifecycle@example.com")
    key_edit = str(uuid.uuid4())
    key_delete = str(uuid.uuid4())
    key_legit_1 = str(uuid.uuid4())
    key_legit_2 = str(uuid.uuid4())

    # 1. Create and edit tx, then replay original creation request -> must NOT revert edit
    created_edit = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_edit},
        json=_base_payload(amount="100.00", description="Initial sale"),
    )
    assert created_edit.status_code == 201
    edit_id = created_edit.json()["id"]

    updated = client.put(
        f"/api/transactions/{edit_id}",
        headers={"X-CSRF-Token": csrf},
        json=_base_payload(amount="150.00", description="Corrected sale"),
    )
    assert updated.status_code == 200

    replay_after_edit = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_edit},
        json=_base_payload(amount="100.00", description="Initial sale"),
    )
    assert replay_after_edit.status_code == 200
    assert replay_after_edit.headers.get("Idempotency-Replayed") == "true"
    assert replay_after_edit.json()["id"] == edit_id
    assert replay_after_edit.json()["amount"] == "150.00"
    assert replay_after_edit.json()["description"] == "Corrected sale"

    # 2. Create and delete tx, then replay -> 409 and must NOT recreate tx
    created_del = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_delete},
        json=_base_payload(amount="75.00", description="To delete"),
    )
    assert created_del.status_code == 201
    del_id = created_del.json()["id"]

    assert (
        client.delete(
            f"/api/transactions/{del_id}",
            headers={"X-CSRF-Token": csrf},
        ).status_code
        == 204
    )

    key_row = db_session.scalar(
        select(TransactionIdempotencyKey).where(
            TransactionIdempotencyKey.user_id == user_id,
            TransactionIdempotencyKey.idempotency_key == uuid.UUID(key_delete),
        )
    )
    assert key_row is not None
    assert key_row.transaction_id is None

    replay_after_delete = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_delete},
        json=_base_payload(amount="75.00", description="To delete"),
    )
    assert replay_after_delete.status_code == 409
    assert replay_after_delete.json()["code"] == "IDEMPOTENCY_TRANSACTION_DELETED"
    assert "deleted" in replay_after_delete.json()["detail"].lower()

    # 3. Two legitimate identical sales with different keys -> both created
    sale1 = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_legit_1},
        json=_base_payload(amount="50.00", description="Coffee"),
    )
    sale2 = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_legit_2},
        json=_base_payload(amount="50.00", description="Coffee"),
    )
    assert sale1.status_code == 201
    assert sale2.status_code == 201
    assert sale1.json()["id"] != sale2.json()["id"]

    # Replay sale1 once more -> still 100 + 150? No, 150 + 50 + 50 = 250.00
    assert (
        client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_legit_1},
            json=_base_payload(amount="50.00", description="Coffee"),
        ).status_code
        == 200
    )

    # Verify dashboard & closing totals: 150.00 + 50.00 + 50.00 = 250.00
    dash = client.get("/api/dashboard", params={"date": "2025-05-20"}).json()
    assert dash["total_income"] == "250.00"
    assert dash["cash_income"] == "250.00"
    assert dash["transaction_count"] == 3

    # 4. Close business day (opening 1000.00 + 250.00 = 1250.00)
    closed = client.post(
        "/api/closings/2025-05-20/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "1000.00", "counted_cash": "1250.00"},
    )
    assert closed.status_code == 200
    assert closed.json()["expected_cash"] == "1250.00"

    # Retrying a successful creation AFTER day closing returns existing tx, alters nothing
    replay_after_close = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key_legit_2},
        json=_base_payload(amount="50.00", description="Coffee"),
    )
    assert replay_after_close.status_code == 200
    assert replay_after_close.headers.get("Idempotency-Replayed") == "true"
    assert replay_after_close.json()["id"] == sale2.json()["id"]

    # New keyed creation against a closed day -> 409 and stores no key row
    closed_new_key = str(uuid.uuid4())
    blocked_new = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": closed_new_key},
        json=_base_payload(amount="25.00", description="After close"),
    )
    assert blocked_new.status_code == 409
    assert blocked_new.json()["code"] == "BUSINESS_DAY_CLOSED"
    assert (
        db_session.scalar(
            select(TransactionIdempotencyKey).where(
                TransactionIdempotencyKey.user_id == user_id,
                TransactionIdempotencyKey.idempotency_key == uuid.UUID(closed_new_key),
            )
        )
        is None
    )

    # Reopen day -> retrying with closed_new_key now succeeds
    assert (
        client.post("/api/closings/2025-05-20/reopen", headers={"X-CSRF-Token": csrf}).status_code
        == 200
    )
    after_reopen = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": closed_new_key},
        json=_base_payload(amount="25.00", description="After close"),
    )
    assert after_reopen.status_code == 201


def test_real_postgresql_concurrent_idempotent_submissions_and_closing_races(
    test_session_factory: sessionmaker[Session],
) -> None:
    """
    Exercise real multi-connection PostgreSQL row locking & UNIQUE enforcement:
      1. Two simultaneous identical keyed submissions create exactly 1 transaction.
      2. Two simultaneous conflicting payloads with the same key -> 1 succeeds, 1 raises mismatch 409.
      3. Concurrent keyed creation vs day closing in both execution orders.
    """
    setup_db = test_session_factory()
    user = User(
        full_name="Concurrent Idem User",
        store_name="Concurrent Store",
        email=f"concurrent-idem-{uuid.uuid4().hex}@example.com",
        password_hash=hash_password("password123"),
    )
    setup_db.add(user)
    setup_db.commit()
    setup_db.refresh(user)
    user_id = user.id
    setup_db.close()

    try:
        # 1. Concurrent identical submissions
        same_key = uuid.uuid4()
        barrier_same = threading.Barrier(2)
        same_results: list[tuple[int, bool]] = []

        def _worker_same():
            db = test_session_factory()
            try:
                barrier_same.wait(timeout=5)
                res = create_transaction_with_idempotency(
                    db,
                    user_id=user_id,
                    payload=_make_schema_payload(business_date="2025-05-19", amount="300.00"),
                    idempotency_key=same_key,
                )
                same_results.append((res.transaction.id, res.replayed))
            finally:
                db.close()

        t1 = threading.Thread(target=_worker_same)
        t2 = threading.Thread(target=_worker_same)
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)

        assert len(same_results) == 2
        assert len({tx_id for tx_id, _ in same_results}) == 1
        assert sorted(replayed for _, replayed in same_results) == [False, True]

        # 2. Concurrent conflicting payloads with the same key
        conflict_key = uuid.uuid4()
        barrier_conflict = threading.Barrier(2)
        conflict_outcomes: list[str] = []

        def _worker_conflict(amount: str):
            db = test_session_factory()
            try:
                barrier_conflict.wait(timeout=5)
                create_transaction_with_idempotency(
                    db,
                    user_id=user_id,
                    payload=_make_schema_payload(business_date="2025-05-19", amount=amount),
                    idempotency_key=conflict_key,
                )
                conflict_outcomes.append(f"ok:{amount}")
            except IdempotencyPayloadMismatchError:
                conflict_outcomes.append("mismatch_409")
            finally:
                db.close()

        tc1 = threading.Thread(target=_worker_conflict, args=("100.00",))
        tc2 = threading.Thread(target=_worker_conflict, args=("200.00",))
        tc1.start()
        tc2.start()
        tc1.join(timeout=10)
        tc2.join(timeout=10)

        assert len(conflict_outcomes) == 2
        assert "mismatch_409" in conflict_outcomes
        assert sum(1 for item in conflict_outcomes if item.startswith("ok:")) == 1

        # 3a. Closer locks User first & closes 2025-05-20 -> concurrent keyed creation rejects 409
        bdate_close_first = date(2025, 5, 20)
        close_lock = threading.Event()
        race_a: dict[str, str] = {}
        key_race_a = uuid.uuid4()

        def _closer_first():
            db = test_session_factory()
            try:
                db.execute(select(User.id).where(User.id == user_id).with_for_update()).one()
                close_lock.set()
                pytime.sleep(0.25)
                close_business_day(
                    db,
                    user_id=user_id,
                    business_date=bdate_close_first,
                    counted_cash=Decimal("500.00"),
                    opening_cash=Decimal("500.00"),
                )
                race_a["closer"] = "closed"
            finally:
                db.close()

        def _creator_second():
            assert close_lock.wait(timeout=5)
            db = test_session_factory()
            try:
                create_transaction_with_idempotency(
                    db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        type=TransactionType.INCOME,
                        description="Late keyed tx",
                        category="Sales",
                        amount=Decimal("100.00"),
                        payment_method=PaymentMethod.CASH,
                        business_date=bdate_close_first,
                        transaction_time=time(10, 0),
                    ),
                    idempotency_key=key_race_a,
                )
                race_a["creator"] = "created"
            except BusinessDayClosedError:
                race_a["creator"] = "rejected_409"
            finally:
                db.close()

        ta1 = threading.Thread(target=_closer_first)
        ta2 = threading.Thread(target=_creator_second)
        ta1.start()
        ta2.start()
        ta1.join(timeout=10)
        ta2.join(timeout=10)
        assert race_a == {"closer": "closed", "creator": "rejected_409"}

        # 3b. Keyed creator locks User first & commits -> concurrent closer waits and includes tx
        bdate_create_first = date(2025, 5, 21)
        create_lock = threading.Event()
        race_b: dict[str, str] = {}
        key_race_b = uuid.uuid4()

        def _creator_first():
            db = test_session_factory()
            try:
                db.execute(select(User.id).where(User.id == user_id).with_for_update()).one()
                create_lock.set()
                pytime.sleep(0.25)
                create_transaction_with_idempotency(
                    db,
                    user_id=user_id,
                    payload=TransactionCreate(
                        type=TransactionType.INCOME,
                        description="Committed before close",
                        category="Sales",
                        amount=Decimal("250.00"),
                        payment_method=PaymentMethod.CASH,
                        business_date=bdate_create_first,
                        transaction_time=time(11, 0),
                    ),
                    idempotency_key=key_race_b,
                )
                race_b["creator"] = "created"
            finally:
                db.close()

        def _closer_second():
            assert create_lock.wait(timeout=5)
            db = test_session_factory()
            try:
                res = close_business_day(
                    db,
                    user_id=user_id,
                    business_date=bdate_create_first,
                    counted_cash=Decimal("1250.00"),
                    opening_cash=Decimal("1000.00"),
                )
                race_b["expected"] = str(res.expected_cash)
                race_b["diff"] = str(res.difference)
            finally:
                db.close()

        tb1 = threading.Thread(target=_creator_first)
        tb2 = threading.Thread(target=_closer_second)
        tb1.start()
        tb2.start()
        tb1.join(timeout=10)
        tb2.join(timeout=10)
        assert race_b == {"creator": "created", "expected": "1250.00", "diff": "0.00"}

        # Final DB integrity check: no duplicate or orphaned idempotency rows
        verify_db = test_session_factory()
        try:
            txs = list(
                verify_db.scalars(select(Transaction).where(Transaction.user_id == user_id)).all()
            )
            keys = list(
                verify_db.scalars(
                    select(TransactionIdempotencyKey).where(
                        TransactionIdempotencyKey.user_id == user_id
                    )
                ).all()
            )
            assert len(txs) == 3  # same_key (1), conflict_key (1), key_race_b (1)
            assert len(keys) == 3
            assert {k.transaction_id for k in keys} == {t.id for t in txs}
        finally:
            verify_db.close()
    finally:
        cleanup_db = test_session_factory()
        target = cleanup_db.get(User, user_id)
        if target is not None:
            cleanup_db.delete(target)
            cleanup_db.commit()
        cleanup_db.close()


def test_structured_409_conflict_codes_preserve_detail_and_status(
    client: TestClient,
) -> None:
    _, csrf = _register_user(client, "idem_codes@example.com")
    key = str(uuid.uuid4())
    payload = _base_payload(amount="300.00", description="Initial Item")

    created = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
        json=payload,
    )
    assert created.status_code == 201
    tx_id = created.json()["id"]

    # 1. Payload mismatch -> 409 IDEMPOTENCY_PAYLOAD_MISMATCH
    mismatch = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
        json=_base_payload(amount="305.00", description="Initial Item"),
    )
    assert mismatch.status_code == 409
    mismatch_body = mismatch.json()
    assert mismatch_body["code"] == "IDEMPOTENCY_PAYLOAD_MISMATCH"
    assert isinstance(mismatch_body["detail"], str) and mismatch_body["detail"]

    # 2. Deleted transaction replay -> 409 IDEMPOTENCY_TRANSACTION_DELETED
    deleted = client.delete(f"/api/transactions/{tx_id}", headers={"X-CSRF-Token": csrf})
    assert deleted.status_code == 204
    deleted_replay = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": key},
        json=payload,
    )
    assert deleted_replay.status_code == 409
    deleted_body = deleted_replay.json()
    assert deleted_body["code"] == "IDEMPOTENCY_TRANSACTION_DELETED"
    assert isinstance(deleted_body["detail"], str) and deleted_body["detail"]

    # 3. Closed day -> 409 BUSINESS_DAY_CLOSED
    closed = client.post(
        "/api/closings/2025-05-20/close",
        headers={"X-CSRF-Token": csrf},
        json={"opening_cash": "0.00", "counted_cash": "0.00"},
    )
    assert closed.status_code == 200
    closed_new = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf, "Idempotency-Key": str(uuid.uuid4())},
        json=_base_payload(amount="50.00", description="After Close"),
    )
    assert closed_new.status_code == 409
    closed_body = closed_new.json()
    assert closed_body["code"] == "BUSINESS_DAY_CLOSED"
    assert isinstance(closed_body["detail"], str) and closed_body["detail"]


def test_strict_mid_insert_rollback_after_transaction_flush_before_key_insert(
    test_session_factory: sessionmaker[Session],
) -> None:
    """
    Inject a failure strictly AFTER Transaction INSERT has been flushed into PostgreSQL
    and BEFORE TransactionIdempotencyKey is persisted, proving complete rollback via an
    independent session and single-creation integrity upon retry.
    """
    seed_db = test_session_factory()
    user = User(
        full_name="Strict Rollback User",
        store_name="Rollback Store",
        email=f"strict-rollback-{uuid.uuid4().hex}@example.com",
        password_hash=hash_password("password123"),
    )
    seed_db.add(user)
    seed_db.commit()
    seed_db.refresh(user)
    user_id = user.id
    email = user.email
    seed_db.close()

    key = uuid.uuid4()
    payload = _make_schema_payload(amount="1250.00", description="Mid-Insert Failure Sale")
    flushed_tx_ids: list[int] = []

    try:
        work_db = test_session_factory()
        real_add = work_db.add

        def _fail_before_key_insert(instance):
            if isinstance(instance, TransactionIdempotencyKey):
                # Prove Transaction INSERT already executed in this uncommitted PG transaction
                assert instance.transaction_id is not None
                uncommitted_id = work_db.scalar(
                    select(Transaction.id).where(Transaction.id == instance.transaction_id)
                )
                assert uncommitted_id == instance.transaction_id
                flushed_tx_ids.append(uncommitted_id)
                raise RuntimeError("injected failure strictly after Transaction flush and before key insert")
            return real_add(instance)

        work_db.add = _fail_before_key_insert
        try:
            with pytest.raises(RuntimeError, match="strictly after Transaction flush"):
                create_transaction_with_idempotency(
                    work_db,
                    user_id=user_id,
                    payload=payload,
                    idempotency_key=key,
                )
        finally:
            work_db.close()

        assert len(flushed_tx_ids) == 1

        # Verify via an independent PostgreSQL session that zero partial records survived rollback
        verify_db = test_session_factory()
        try:
            assert (
                verify_db.scalar(select(Transaction).where(Transaction.user_id == user_id))
                is None
            )
            assert (
                verify_db.scalar(select(Transaction).where(Transaction.id == flushed_tx_ids[0]))
                is None
            )
            assert (
                verify_db.scalar(
                    select(TransactionIdempotencyKey).where(
                        TransactionIdempotencyKey.user_id == user_id
                    )
                )
                is None
            )
        finally:
            verify_db.close()

        # Login and retry with the same key via HTTP backed by committed real PG sessions
        def _override_committed_db():
            sess = test_session_factory()
            try:
                yield sess
            finally:
                sess.close()

        app.dependency_overrides[get_db] = _override_committed_db
        try:
            with TestClient(app) as real_client:
                login_resp = real_client.post(
                    "/api/auth/login",
                    json={"email": email, "password": "password123"},
                )
                assert login_resp.status_code == 200
                csrf = real_client.cookies.get("csrf_token")
                assert csrf

                retried = real_client.post(
                    "/api/transactions",
                    headers={"X-CSRF-Token": csrf, "Idempotency-Key": str(key)},
                    json=_base_payload(amount="1250.00", description="Mid-Insert Failure Sale"),
                )
                assert retried.status_code == 201
                created_id = retried.json()["id"]

                dash = real_client.get("/api/dashboard", params={"date": "2025-05-20"})
                assert dash.status_code == 200
                assert dash.json()["total_income"] == "1250.00"
                assert dash.json()["transaction_count"] == 1
        finally:
            app.dependency_overrides.clear()

        # Independent session confirms exactly 1 transaction and 1 linked idempotency key
        verify_after_db = test_session_factory()
        try:
            txs = list(
                verify_after_db.scalars(select(Transaction).where(Transaction.user_id == user_id)).all()
            )
            keys = list(
                verify_after_db.scalars(
                    select(TransactionIdempotencyKey).where(
                        TransactionIdempotencyKey.user_id == user_id
                    )
                ).all()
            )
            assert len(txs) == 1
            assert txs[0].id == created_id
            assert len(keys) == 1
            assert keys[0].transaction_id == created_id
        finally:
            verify_after_db.close()
    finally:
        cleanup_db = test_session_factory()
        target = cleanup_db.get(User, user_id)
        if target is not None:
            cleanup_db.delete(target)
            cleanup_db.commit()
        cleanup_db.close()


def test_stale_user_a_csrf_header_with_user_b_session_cookies_is_rejected_with_403(
    client: TestClient,
    db_session: Session,
) -> None:
    """
    Simulate the ownership race where Tab 1 pinned User A's CSRF token after authApi.getMe(),
    then Tab 2 switched the browser cookie jar to User B before POST /api/transactions ran.
    Server-side HMAC + double-submit CSRF validation rejects the cross-account request with 403.
    """
    user_a_id, csrf_a = _register_user(client, "race_user_a@example.com")
    # Switching browser cookies to User B overwrites access_token + csrf_token cookies
    user_b_id, csrf_b = _register_user(client, "race_user_b@example.com")
    assert csrf_a != csrf_b

    # Tab 1 submits User A's payload + User A's pinned X-CSRF-Token while browser carries User B's cookies
    race_resp = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf_a, "Idempotency-Key": str(uuid.uuid4())},
        json=_base_payload(amount="5000.00", description="Stale User A Payload"),
    )
    assert race_resp.status_code == 403
    assert (
        db_session.scalar(select(Transaction).where(Transaction.user_id == user_b_id))
        is None
    )
    assert (
        db_session.scalar(select(Transaction).where(Transaction.user_id == user_a_id))
        is None
    )
    assert (
        db_session.scalar(
            select(TransactionIdempotencyKey).where(
                TransactionIdempotencyKey.user_id.in_([user_a_id, user_b_id])
            )
        )
        is None
    )

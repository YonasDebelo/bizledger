from fastapi.testclient import TestClient


def _register_user(client: TestClient, email: str, full_name: str = "Owner", store_name: str = "Main Store") -> tuple[int, str]:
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


def test_create_list_get_update_delete_transaction_lifecycle(client: TestClient) -> None:
    _user_id, csrf = _register_user(client, "ledger1@example.com")

    # Create income (cash) with 1 decimal digit -> returned as fixed 2-decimal string
    create_resp = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={
            "type": "income",
            "description": "Cash sale - Invoice #1045",
            "category": "Sales",
            "amount": "1250.5",
            "payment_method": "cash",
            "business_date": "2025-05-20",
            "transaction_time": "11:32",
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    tx_id = created["id"]
    assert created["amount"] == "1250.50"
    assert created["type"] == "income"
    assert created["payment_method"] == "cash"
    assert created["business_date"] == "2025-05-20"
    assert created["transaction_time"] == "11:32:00"
    assert created["status"] == "Completed"

    # View transaction details
    detail_resp = client.get(f"/api/transactions/{tx_id}")
    assert detail_resp.status_code == 200
    assert detail_resp.json()["description"] == "Cash sale - Invoice #1045"

    # List transactions
    list_resp = client.get("/api/transactions", params={"business_date": "2025-05-20"})
    assert list_resp.status_code == 200
    list_body = list_resp.json()
    assert list_body["total"] == 1
    assert list_body["items"][0]["id"] == tx_id

    # Update transaction
    update_resp = client.put(
        f"/api/transactions/{tx_id}",
        headers={"X-CSRF-Token": csrf},
        json={
            "type": "expense",
            "description": "Updated supplier payment",
            "category": "Supplies",
            "amount": "420.00",
            "payment_method": "mobile_money",
            "business_date": "2025-05-20",
            "transaction_time": "12:15",
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()
    assert updated["type"] == "expense"
    assert updated["payment_method"] == "mobile_money"
    assert updated["amount"] == "420.00"

    # Delete transaction
    delete_resp = client.delete(
        f"/api/transactions/{tx_id}",
        headers={"X-CSRF-Token": csrf},
    )
    assert delete_resp.status_code == 204

    assert client.get(f"/api/transactions/{tx_id}").status_code == 404
    assert client.get("/api/transactions").json()["total"] == 0


def test_supports_all_payment_methods_types_filters_and_pagination(client: TestClient) -> None:
    _user_id, csrf = _register_user(client, "filters@example.com")

    samples = [
        ("income", "Cash sale #1", "Sales", "500.00", "cash", "2025-05-20", "08:00"),
        ("income", "Card sale #2", "Sales", "1650.00", "card", "2025-05-20", "09:05"),
        ("income", "Mobile money sale #3", "Sales", "850.00", "mobile_money", "2025-05-20", "10:15"),
        ("expense", "Milk purchase", "Supplies", "260.00", "cash", "2025-05-20", "11:00"),
        ("expense", "Different day rent", "Expenses", "3000.00", "card", "2025-05-19", "16:00"),
    ]
    for tx_type, desc, cat, amount, method, bdate, btime in samples:
        res = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf},
            json={
                "type": tx_type,
                "description": desc,
                "category": cat,
                "amount": amount,
                "payment_method": method,
                "business_date": bdate,
                "transaction_time": btime,
            },
        )
        assert res.status_code == 201

    # Filter by business_date
    may20 = client.get("/api/transactions", params={"business_date": "2025-05-20"}).json()
    assert may20["total"] == 4

    # Filter by type=expense
    expenses = client.get(
        "/api/transactions",
        params={"business_date": "2025-05-20", "type": "expense"},
    ).json()
    assert expenses["total"] == 1
    assert expenses["items"][0]["description"] == "Milk purchase"

    # Filter by payment_method=mobile_money
    momo = client.get(
        "/api/transactions",
        params={"business_date": "2025-05-20", "payment_method": "mobile_money"},
    ).json()
    assert momo["total"] == 1
    assert momo["items"][0]["payment_method"] == "mobile_money"

    # Filter digital_only (card + mobile_money)
    digital = client.get(
        "/api/transactions",
        params={"business_date": "2025-05-20", "digital_only": True},
    ).json()
    assert digital["total"] == 2

    # Search query
    searched = client.get(
        "/api/transactions",
        params={"business_date": "2025-05-20", "search": "milk"},
    ).json()
    assert searched["total"] == 1

    # Pagination
    page1 = client.get(
        "/api/transactions",
        params={"business_date": "2025-05-20", "page": 1, "page_size": 2},
    ).json()
    page2 = client.get(
        "/api/transactions",
        params={"business_date": "2025-05-20", "page": 2, "page_size": 2},
    ).json()
    assert page1["total"] == 4
    assert page1["total_pages"] == 2
    assert len(page1["items"]) == 2
    assert len(page2["items"]) == 2
    assert {item["id"] for item in page1["items"]}.isdisjoint(
        {item["id"] for item in page2["items"]}
    )


def test_transaction_validation_rejects_invalid_amounts_types_and_methods(client: TestClient) -> None:
    _user_id, csrf = _register_user(client, "validate@example.com")

    base = {
        "type": "income",
        "description": "Test sale",
        "category": "Sales",
        "amount": "100.00",
        "payment_method": "cash",
        "business_date": "2025-05-20",
        "transaction_time": "10:00",
    }

    for bad_amount in ("0", "0.00", "-50.00", "12.345", "not-a-number"):
        resp = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf},
            json={**base, "amount": bad_amount},
        )
        assert resp.status_code == 422

    bad_type = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={**base, "type": "transfer"},
    )
    assert bad_type.status_code == 422

    bad_method = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json={**base, "payment_method": "upi"},
    )
    assert bad_method.status_code == 422

    for bad_desc in ("", "   ", "x" * 256):
        desc_resp = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf},
            json={**base, "description": bad_desc},
        )
        assert desc_resp.status_code == 422

    for bad_date in ("2025-02-30", "2025/05/20", "not-a-date", ""):
        date_resp = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf},
            json={**base, "business_date": bad_date},
        )
        assert date_resp.status_code == 422

    for bad_time in ("25:00", "11:75", "not-a-time"):
        time_resp = client.post(
            "/api/transactions",
            headers={"X-CSRF-Token": csrf},
            json={**base, "transaction_time": bad_time},
        )
        assert time_resp.status_code == 422


def test_transaction_requires_auth_and_csrf(client: TestClient) -> None:
    assert client.get("/api/transactions").status_code == 401
    assert client.post("/api/transactions", json={}).status_code == 401

    _user_id, _csrf = _register_user(client, "csrf_tx@example.com")
    missing_csrf = client.post(
        "/api/transactions",
        json={
            "type": "income",
            "description": "Sale",
            "category": "Sales",
            "amount": "10.00",
            "payment_method": "cash",
            "business_date": "2025-05-20",
            "transaction_time": "09:00",
        },
    )
    assert missing_csrf.status_code == 403


def test_user_isolation_prevents_cross_user_read_edit_delete(client: TestClient) -> None:
    user_a_id, csrf_a = _register_user(client, "owner_a@example.com", "Owner A", "Store A")
    user_b_id, csrf_b = _register_user(client, "owner_b@example.com", "Owner B", "Store B")

    # Log back in as User A and try spoofing user_id=user_b_id
    client.cookies.clear()
    login_a = client.post(
        "/api/auth/login",
        json={"email": "owner_a@example.com", "password": "password123"},
    )
    assert login_a.status_code == 200
    csrf_a = client.cookies.get("csrf_token")

    created_a = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "user_id": user_b_id,  # Spoof attempt must be ignored
            "type": "income",
            "description": "Owner A private sale",
            "category": "Sales",
            "amount": "900.00",
            "payment_method": "cash",
            "business_date": "2025-05-20",
            "transaction_time": "10:30",
        },
    )
    assert created_a.status_code == 201
    tx_a_id = created_a.json()["id"]
    assert "user_id" not in created_a.json() or created_a.json()["user_id"] == user_a_id

    # Log in as User B
    client.cookies.clear()
    login_b = client.post(
        "/api/auth/login",
        json={"email": "owner_b@example.com", "password": "password123"},
    )
    assert login_b.status_code == 200
    csrf_b = client.cookies.get("csrf_token")

    # User B cannot see User A's transaction in list
    list_b = client.get("/api/transactions")
    assert list_b.status_code == 200
    assert list_b.json()["total"] == 0

    # User B cannot read, edit, or delete User A's transaction
    assert client.get(f"/api/transactions/{tx_a_id}").status_code == 404
    assert (
        client.put(
            f"/api/transactions/{tx_a_id}",
            headers={"X-CSRF-Token": csrf_b},
            json={
                "type": "expense",
                "description": "Tampered",
                "category": "Expenses",
                "amount": "1.00",
                "payment_method": "cash",
                "business_date": "2025-05-20",
                "transaction_time": "10:30",
            },
        ).status_code
        == 404
    )
    assert (
        client.delete(
            f"/api/transactions/{tx_a_id}",
            headers={"X-CSRF-Token": csrf_b},
        ).status_code
        == 404
    )

    # Confirm User A's record is still intact
    client.cookies.clear()
    client.post(
        "/api/auth/login",
        json={"email": "owner_a@example.com", "password": "password123"},
    )
    still_there = client.get(f"/api/transactions/{tx_a_id}")
    assert still_there.status_code == 200
    assert still_there.json()["description"] == "Owner A private sale"

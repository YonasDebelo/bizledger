from fastapi.testclient import TestClient


def _register_and_get_csrf(client: TestClient, email: str) -> str:
    client.cookies.clear()
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": "Dashboard Owner",
            "store_name": "Bole Store",
            "email": email,
            "password": "password123",
        },
    )
    assert resp.status_code == 201
    csrf = client.cookies.get("csrf_token")
    assert csrf
    return csrf


def _create_tx(client: TestClient, csrf: str, **overrides) -> dict:
    payload = {
        "type": "income",
        "description": "Sale",
        "category": "Sales",
        "amount": "100.00",
        "payment_method": "cash",
        "business_date": "2025-05-20",
        "transaction_time": "10:00",
        **overrides,
    }
    resp = client.post("/api/transactions", headers={"X-CSRF-Token": csrf}, json=payload)
    assert resp.status_code == 201
    return resp.json()


def test_dashboard_requires_auth_and_validates_date(client: TestClient) -> None:
    assert client.get("/api/dashboard", params={"date": "2025-05-20"}).status_code == 401

    _register_and_get_csrf(client, "dash_validate@example.com")

    assert client.get("/api/dashboard").status_code == 422
    for bad_date in ("2025-02-30", "2025/05/20", "not-a-date", ""):
        assert client.get("/api/dashboard", params={"date": bad_date}).status_code == 422


def test_dashboard_returns_zero_strings_for_empty_day(client: TestClient) -> None:
    _register_and_get_csrf(client, "dash_empty@example.com")

    resp = client.get("/api/dashboard", params={"date": "2025-05-20"})
    assert resp.status_code == 200
    body = resp.json()
    assert body == {
        "business_date": "2025-05-20",
        "total_income": "0.00",
        "total_expenses": "0.00",
        "net_movement": "0.00",
        "cash_income": "0.00",
        "cash_expenses": "0.00",
        "card_income": "0.00",
        "card_expenses": "0.00",
        "mobile_money_income": "0.00",
        "mobile_money_expenses": "0.00",
        "bank_deposits": "0.00",
        "bank_withdrawals": "0.00",
        "owner_withdrawals": "0.00",
        "owner_contributions": "0.00",
        "net_cash_movements": "0.00",
        "net_drawer_movement": "0.00",
        "credit_sales_total": "0.00",
        "credit_initial_cash": "0.00",
        "credit_initial_card": "0.00",
        "credit_initial_mobile_money": "0.00",
        "credit_repayments_cash": "0.00",
        "credit_repayments_card": "0.00",
        "credit_repayments_mobile_money": "0.00",
        "credit_repayments_total": "0.00",
        "new_unpaid_credit": "0.00",
        "total_cash_received": "0.00",
        "total_digital_received": "0.00",
        "total_money_received": "0.00",
        "outstanding_credit_as_of_date": "0.00",
        "outstanding_credit_current": "0.00",
        "overdue_credit_amount": "0.00",
        "overdue_customer_count": 0,
        "transaction_count": 0,
        "recent_transactions": [],
    }


def test_dashboard_aggregates_all_methods_caps_recent_at_5_and_updates_on_edit_delete(
    client: TestClient,
) -> None:
    csrf = _register_and_get_csrf(client, "dash_full@example.com")

    tx_cash = _create_tx(client, csrf, description="Cash #1", amount="1250.00", payment_method="cash", transaction_time="08:00")
    _create_tx(client, csrf, description="Card #2", amount="1650.50", payment_method="card", transaction_time="09:00")
    _create_tx(client, csrf, description="MoMo #3", amount="850.25", payment_method="mobile_money", transaction_time="10:00")
    tx_exp_cash = _create_tx(client, csrf, type="expense", description="Supplies #4", category="Supplies", amount="420.00", payment_method="cash", transaction_time="11:00")
    _create_tx(client, csrf, type="expense", description="Card fee #5", category="Expenses", amount="50.75", payment_method="card", transaction_time="11:30")
    _create_tx(client, csrf, type="expense", description="MoMo fee #6", category="Expenses", amount="30.00", payment_method="mobile_money", transaction_time="11:45")
    # Different business date must not bleed into 2025-05-20
    _create_tx(client, csrf, description="Yesterday sale", amount="9999.00", business_date="2025-05-19")

    dash = client.get("/api/dashboard", params={"date": "2025-05-20"}).json()
    assert dash["total_income"] == "3750.75"
    assert dash["total_expenses"] == "500.75"
    assert dash["net_movement"] == "3250.00"
    assert dash["cash_income"] == "1250.00"
    assert dash["cash_expenses"] == "420.00"
    assert dash["card_income"] == "1650.50"
    assert dash["card_expenses"] == "50.75"
    assert dash["mobile_money_income"] == "850.25"
    assert dash["mobile_money_expenses"] == "30.00"
    assert dash["transaction_count"] == 6
    assert len(dash["recent_transactions"]) == 5
    assert dash["recent_transactions"][0]["description"] == "MoMo fee #6"

    # Edit cash income and delete cash expense -> next dashboard fetch reflects changes immediately
    edit_resp = client.put(
        f"/api/transactions/{tx_cash['id']}",
        headers={"X-CSRF-Token": csrf},
        json={
            "type": "income",
            "description": "Cash #1 edited",
            "category": "Sales",
            "amount": "2000.00",
            "payment_method": "cash",
            "business_date": "2025-05-20",
            "transaction_time": "08:00",
        },
    )
    assert edit_resp.status_code == 200

    del_resp = client.delete(
        f"/api/transactions/{tx_exp_cash['id']}",
        headers={"X-CSRF-Token": csrf},
    )
    assert del_resp.status_code == 204

    updated_dash = client.get("/api/dashboard", params={"date": "2025-05-20"}).json()
    assert updated_dash["total_income"] == "4500.75"
    assert updated_dash["total_expenses"] == "80.75"
    assert updated_dash["net_movement"] == "4420.00"
    assert updated_dash["cash_income"] == "2000.00"
    assert updated_dash["cash_expenses"] == "0.00"
    assert updated_dash["transaction_count"] == 5


def test_dashboard_user_isolation(client: TestClient) -> None:
    csrf_a = _register_and_get_csrf(client, "dash_user_a@example.com")
    _create_tx(client, csrf_a, description="User A secret", amount="5000.00", payment_method="cash")

    _register_and_get_csrf(client, "dash_user_b@example.com")
    dash_b = client.get("/api/dashboard", params={"date": "2025-05-20"})
    assert dash_b.status_code == 200
    assert dash_b.json()["total_income"] == "0.00"
    assert dash_b.json()["transaction_count"] == 0
    assert dash_b.json()["recent_transactions"] == []

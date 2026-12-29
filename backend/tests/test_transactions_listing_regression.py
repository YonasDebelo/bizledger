"""Permanent PostgreSQL regression tests for GET /api/transactions search, filtering, ordering, and pagination."""

import math
from typing import Any

from fastapi.testclient import TestClient


def _register_and_get_csrf(
    client: TestClient,
    *,
    email: str,
    full_name: str,
    store_name: str,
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


def _login_and_get_csrf(client: TestClient, *, email: str) -> str:
    client.cookies.clear()
    resp = client.post(
        "/api/auth/login",
        json={"email": email, "password": "password123"},
    )
    assert resp.status_code == 200
    csrf = client.cookies.get("csrf_token")
    assert csrf
    return csrf


def _seed_record(client: TestClient, csrf: str, payload: dict[str, Any]) -> dict[str, Any]:
    resp = client.post(
        "/api/transactions",
        headers={"X-CSRF-Token": csrf},
        json=payload,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _expected_query_result(
    records: list[dict[str, Any]],
    *,
    business_date: str | None = None,
    search: str | None = None,
    entry_scope: str = "all",
    entry_kind: str | None = None,
    tx_type: str | None = None,
    payment_method: str | None = None,
    digital_only: bool = False,
    page: int = 1,
    page_size: int = 8,
) -> tuple[list[int], int, int]:
    """
    Independent Python reference oracle for GET /api/transactions behavior.
    Derives expected IDs, total, and total_pages without reusing production query code.
    """
    cash_movement_kinds = {
        "bank_deposit",
        "bank_withdrawal",
        "owner_withdrawal",
        "owner_contribution",
    }
    filtered: list[dict[str, Any]] = []
    trimmed_search = search.strip().lower() if search is not None else ""

    for rec in records:
        if business_date is not None and rec["business_date"] != business_date:
            continue
        if entry_scope == "operating" and rec["entry_kind"] != "operating":
            continue
        if entry_scope == "cash_movement" and rec["entry_kind"] not in cash_movement_kinds:
            continue
        if entry_kind is not None and rec["entry_kind"] != entry_kind:
            continue
        if tx_type is not None and rec["type"] != tx_type:
            continue
        if payment_method is not None:
            if rec["payment_method"] != payment_method:
                continue
        elif digital_only:
            if rec["payment_method"] not in {"card", "mobile_money"}:
                continue
        if trimmed_search:
            haystack_desc = rec["description"].lower()
            haystack_cat = rec["category"].lower()
            if trimmed_search not in haystack_desc and trimmed_search not in haystack_cat:
                continue
        filtered.append(rec)

    ordered = sorted(
        filtered,
        key=lambda r: (r["business_date"], r["transaction_time"], r["id"]),
        reverse=True,
    )
    total = len(ordered)
    total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
    offset = (page - 1) * page_size
    page_ids = [r["id"] for r in ordered[offset : offset + page_size]]
    return page_ids, total, total_pages


def _build_representative_dataset() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Build 37 transactions for Owner A (33 on primary date 2025-07-10 + 4 on adjacent dates)
    and 12 overlapping transactions for Owner B to test isolation.
    """
    primary_date = "2025-07-10"
    owner_a_specs: list[dict[str, Any]] = [
        # Operating income (12 records, spanning cash / card / mobile_money + wildcards + identical times)
        {"entry_kind": "operating", "type": "income", "amount": "150.00", "description": "Roast Coffee Batch A", "category": "Sales", "payment_method": "cash", "business_date": primary_date, "transaction_time": "08:05"},
        {"entry_kind": "operating", "type": "income", "amount": "250.00", "description": "Telebirr Counter Sale #1", "category": "Sales", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "08:30"},
        {"entry_kind": "operating", "type": "income", "amount": "480.00", "description": "POS Card Jacket Sale", "category": "Sales", "payment_method": "card", "business_date": primary_date, "transaction_time": "09:00"},
        {"entry_kind": "operating", "type": "income", "amount": "310.00", "description": "100% Pure Honey Jar", "category": "Sales", "payment_method": "cash", "business_date": primary_date, "transaction_time": "09:15"},
        {"entry_kind": "operating", "type": "income", "amount": "190.00", "description": "1000g Sugar Pack", "category": "Sales", "payment_method": "cash", "business_date": primary_date, "transaction_time": "09:30"},
        {"entry_kind": "operating", "type": "income", "amount": "420.00", "description": "Invoice inv_01 Payment", "category": "Sales", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "10:00"},
        {"entry_kind": "operating", "type": "income", "amount": "390.00", "description": "Invoice invA01 Payment", "category": "Sales", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "10:15"},
        {"entry_kind": "operating", "type": "income", "amount": "640.00", "description": "Backslash path\\item sale", "category": "Sales", "payment_method": "card", "business_date": primary_date, "transaction_time": "10:30"},
        # Three records sharing exact business_date and transaction_time (12:00) for deterministic ID ordering
        {"entry_kind": "operating", "type": "income", "amount": "115.00", "description": "Noon Rush Espresso #1", "category": "Sales", "payment_method": "cash", "business_date": primary_date, "transaction_time": "12:00"},
        {"entry_kind": "operating", "type": "income", "amount": "225.00", "description": "Noon Rush Mobile #2", "category": "Sales", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "12:00"},
        {"entry_kind": "operating", "type": "income", "amount": "335.00", "description": "Noon Rush Card #3", "category": "Sales", "payment_method": "card", "business_date": primary_date, "transaction_time": "12:00"},
        {"entry_kind": "operating", "type": "income", "amount": "520.00", "description": "Evening Mobile Tea Order", "category": "Beverage", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "18:45"},

        # Operating expenses (11 records, covering categories Utilities/Supplies/Transport/Expenses + multi-page search hits)
        {"entry_kind": "operating", "type": "expense", "amount": "85.00", "description": "Roast Filters Restock", "category": "Supplies", "payment_method": "cash", "business_date": primary_date, "transaction_time": "07:45"},
        {"entry_kind": "operating", "type": "expense", "amount": "210.00", "description": "Courier Dispatch Fee", "category": "Transport", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "08:50"},
        {"entry_kind": "operating", "type": "expense", "amount": "320.00", "description": "Power Grid Prepaid", "category": "Utilities", "payment_method": "card", "business_date": primary_date, "transaction_time": "11:05"},
        {"entry_kind": "operating", "type": "expense", "amount": "140.00", "description": "Roast Packaging Bags", "category": "Supplies", "payment_method": "cash", "business_date": primary_date, "transaction_time": "11:30"},
        {"entry_kind": "operating", "type": "expense", "amount": "95.00", "description": "Water Bottle Refill", "category": "Utilities", "payment_method": "cash", "business_date": primary_date, "transaction_time": "12:30"},
        {"entry_kind": "operating", "type": "expense", "amount": "450.00", "description": "Wholesale Roast Beans", "category": "Supplies", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "13:15"},
        {"entry_kind": "operating", "type": "expense", "amount": "175.00", "description": "Van Fuel Top-up", "category": "Transport", "payment_method": "card", "business_date": primary_date, "transaction_time": "14:00"},
        {"entry_kind": "operating", "type": "expense", "amount": "65.00", "description": "Cleaning Detergent", "category": "Supplies", "payment_method": "cash", "business_date": primary_date, "transaction_time": "14:40"},
        {"entry_kind": "operating", "type": "expense", "amount": "290.00", "description": "Internet Fiber Plan", "category": "Utilities", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "15:20"},
        {"entry_kind": "operating", "type": "expense", "amount": "130.00", "description": "Paper Cups Bulk", "category": "Supplies", "payment_method": "cash", "business_date": primary_date, "transaction_time": "16:10"},
        {"entry_kind": "operating", "type": "expense", "amount": "540.00", "description": "Roast Machine Service", "category": "Expenses", "payment_method": "card", "business_date": primary_date, "transaction_time": "17:25"},

        # Cash movements (10 records across all 4 subtypes, ensuring multi-page & subtype coverage)
        {"entry_kind": "bank_withdrawal", "amount": "1000.00", "description": "Morning Bank Change", "business_date": primary_date, "transaction_time": "07:30"},
        {"entry_kind": "owner_contribution", "amount": "750.00", "description": "Owner Register Float", "business_date": primary_date, "transaction_time": "07:35"},
        {"entry_kind": "bank_deposit", "amount": "1200.00", "description": "Midday CBE Branch Drop", "business_date": primary_date, "transaction_time": "12:15"},
        {"entry_kind": "owner_withdrawal", "amount": "200.00", "description": "Owner Lunch Draw", "business_date": primary_date, "transaction_time": "12:45"},
        {"entry_kind": "bank_withdrawal", "amount": "500.00", "description": "Afternoon Bank Coins", "business_date": primary_date, "transaction_time": "13:45"},
        {"entry_kind": "owner_contribution", "amount": "300.00", "description": "Owner Petty Cash Add", "business_date": primary_date, "transaction_time": "14:20"},
        {"entry_kind": "bank_deposit", "amount": "1500.00", "description": "Evening Roast Safe Deposit", "business_date": primary_date, "transaction_time": "18:00"},
        {"entry_kind": "owner_withdrawal", "amount": "180.00", "description": "Owner Evening Draw", "business_date": primary_date, "transaction_time": "18:15"},
        {"entry_kind": "bank_deposit", "amount": "400.00", "description": "Late Night Safe Drop", "business_date": primary_date, "transaction_time": "19:30"},
        {"entry_kind": "owner_contribution", "amount": "100.00", "description": "Closing Float Balance", "business_date": primary_date, "transaction_time": "19:45"},

        # Adjacent business dates (4 records) to verify business-date isolation
        {"entry_kind": "operating", "type": "income", "amount": "800.00", "description": "Prior Day Roast Sale", "category": "Sales", "payment_method": "mobile_money", "business_date": "2025-07-09", "transaction_time": "11:00"},
        {"entry_kind": "bank_deposit", "amount": "600.00", "description": "Prior Day Deposit", "business_date": "2025-07-09", "transaction_time": "17:00"},
        {"entry_kind": "operating", "type": "expense", "amount": "350.00", "description": "Next Day Supplies", "category": "Supplies", "payment_method": "cash", "business_date": "2025-07-11", "transaction_time": "09:00"},
        {"entry_kind": "owner_withdrawal", "amount": "120.00", "description": "Next Day Owner Draw", "business_date": "2025-07-11", "transaction_time": "15:00"},
    ]

    # 12 records for Owner B on primary_date with overlapping terms/categories/wildcards
    owner_b_specs: list[dict[str, Any]] = [
        {"entry_kind": "operating", "type": "income", "amount": "999.00", "description": "Owner B Roast Sale", "category": "Sales", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "09:00"},
        {"entry_kind": "operating", "type": "income", "amount": "888.00", "description": "Owner B 100% Honey", "category": "Sales", "payment_method": "card", "business_date": primary_date, "transaction_time": "10:00"},
        {"entry_kind": "operating", "type": "income", "amount": "777.00", "description": "Owner B inv_01 Sale", "category": "Sales", "payment_method": "cash", "business_date": primary_date, "transaction_time": "11:00"},
        {"entry_kind": "operating", "type": "expense", "amount": "111.00", "description": "Owner B Roast Supplies", "category": "Supplies", "payment_method": "cash", "business_date": primary_date, "transaction_time": "12:00"},
        {"entry_kind": "operating", "type": "expense", "amount": "222.00", "description": "Owner B Utilities Bill", "category": "Utilities", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "13:00"},
        {"entry_kind": "operating", "type": "expense", "amount": "333.00", "description": "Owner B Transport", "category": "Transport", "payment_method": "card", "business_date": primary_date, "transaction_time": "14:00"},
        {"entry_kind": "bank_deposit", "amount": "444.00", "description": "Owner B Bank Drop", "business_date": primary_date, "transaction_time": "15:00"},
        {"entry_kind": "bank_withdrawal", "amount": "555.00", "description": "Owner B Bank Withdrawal", "business_date": primary_date, "transaction_time": "15:30"},
        {"entry_kind": "owner_contribution", "amount": "666.00", "description": "Owner B Contribution", "business_date": primary_date, "transaction_time": "16:00"},
        {"entry_kind": "owner_withdrawal", "amount": "125.00", "description": "Owner B Personal Draw", "business_date": primary_date, "transaction_time": "16:30"},
        {"entry_kind": "operating", "type": "income", "amount": "410.00", "description": "Owner B Noon Sale", "category": "Sales", "payment_method": "mobile_money", "business_date": primary_date, "transaction_time": "12:00"},
        {"entry_kind": "operating", "type": "income", "amount": "420.00", "description": "Owner B Late Sale", "category": "Beverage", "payment_method": "cash", "business_date": primary_date, "transaction_time": "19:00"},
    ]

    return owner_a_specs, owner_b_specs


def test_transactions_listing_search_filters_ordering_pagination_and_isolation(
    client: TestClient,
) -> None:
    """
    Verify GET /api/transactions against real PostgreSQL with 37 Owner-A records
    and 12 Owner-B records covering all cases A-L.
    """
    primary_date = "2025-07-10"
    owner_a_specs, owner_b_specs = _build_representative_dataset()

    _uid_a, csrf_a = _register_and_get_csrf(
        client,
        email="list_owner_a@example.com",
        full_name="Owner A",
        store_name="Store A",
    )
    owner_a_records = [_seed_record(client, csrf_a, spec) for spec in owner_a_specs]

    _uid_b, csrf_b = _register_and_get_csrf(
        client,
        email="list_owner_b@example.com",
        full_name="Owner B",
        store_name="Store B",
    )
    owner_b_records = [_seed_record(client, csrf_b, spec) for spec in owner_b_specs]

    # Switch back to Owner A for primary assertions
    csrf_a = _login_and_get_csrf(client, email="list_owner_a@example.com")

    def _assert_matches_oracle(
        records: list[dict[str, Any]],
        *,
        params: dict[str, Any],
        oracle_kwargs: dict[str, Any],
    ) -> dict[str, Any]:
        resp = client.get("/api/transactions", params=params)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        exp_ids, exp_total, exp_total_pages = _expected_query_result(records, **oracle_kwargs)
        assert body["total"] == exp_total
        assert body["total_pages"] == exp_total_pages
        assert body["page"] == oracle_kwargs.get("page", 1)
        assert body["page_size"] == oracle_kwargs.get("page_size", 8)
        assert [item["id"] for item in body["items"]] == exp_ids
        return body

    # H & I. Multi-page listing across 33 records on primary_date + deterministic ordering for identical 12:00 time
    all_page_ids: list[int] = []
    for p in range(1, 6):
        page_body = _assert_matches_oracle(
            owner_a_records,
            params={"business_date": primary_date, "page": p, "page_size": 8},
            oracle_kwargs={"business_date": primary_date, "page": p, "page_size": 8},
        )
        assert page_body["total"] == 33
        assert page_body["total_pages"] == 5
        all_page_ids.extend(item["id"] for item in page_body["items"])
    assert len(all_page_ids) == 33
    assert len(set(all_page_ids)) == 33

    # Verify the three 12:00 records appear strictly in descending ID order across the full list
    noon_records = [
        r for r in owner_a_records if r["business_date"] == primary_date and r["transaction_time"] == "12:00:00"
    ]
    assert len(noon_records) == 3
    noon_positions = [all_page_ids.index(r["id"]) for r in sorted(noon_records, key=lambda x: x["id"], reverse=True)]
    assert noon_positions == sorted(noon_positions)

    # K. Business-date isolation: primary_date excludes 2025-07-09 and 2025-07-11; omitting business_date includes all 37
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": "2025-07-09", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": "2025-07-09", "page": 1, "page_size": 8},
    )
    _assert_matches_oracle(
        owner_a_records,
        params={"page": 1, "page_size": 50},
        oracle_kwargs={"page": 1, "page_size": 50},
    )

    # A. Search matching records beyond the first page ("Roast" spans 6 records: 1 income, 4 expenses, 1 bank_deposit)
    roast_p1 = _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "Roast", "page": 1, "page_size": 2},
        oracle_kwargs={"business_date": primary_date, "search": "Roast", "page": 1, "page_size": 2},
    )
    roast_p2 = _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "Roast", "page": 2, "page_size": 2},
        oracle_kwargs={"business_date": primary_date, "search": "Roast", "page": 2, "page_size": 2},
    )
    roast_p3 = _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "Roast", "page": 3, "page_size": 2},
        oracle_kwargs={"business_date": primary_date, "search": "Roast", "page": 3, "page_size": 2},
    )
    assert roast_p1["total"] == 6
    assert roast_p1["total_pages"] == 3
    assert len(roast_p2["items"]) == 2
    assert len(roast_p3["items"]) == 2
    # Verify non-page-1 roast matches were actually beyond page 1 (offset >= 8) in the unfiltered ledger
    roast_ids = [item["id"] for item in (roast_p1["items"] + roast_p2["items"] + roast_p3["items"])]
    assert any(all_page_ids.index(rid) >= 8 for rid in roast_ids)

    # B. Case-insensitive and whitespace-trimmed search (plus whitespace-only treated as unfiltered)
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "  rOaSt  ", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "  rOaSt  ", "page": 1, "page_size": 8},
    )
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "   ", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "   ", "page": 1, "page_size": 8},
    )

    # C. Description and category search ("Supplies" and "Utilities" match via category)
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "utilities", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "utilities", "page": 1, "page_size": 8},
    )
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "Supplies", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "Supplies", "page": 1, "page_size": 8},
    )

    # D. Literal handling of wildcard characters ('%', '_', '\')
    pct_res = _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "100%", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "100%", "page": 1, "page_size": 8},
    )
    assert [item["description"] for item in pct_res["items"]] == ["100% Pure Honey Jar"]

    underscore_res = _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "inv_01", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "inv_01", "page": 1, "page_size": 8},
    )
    assert [item["description"] for item in underscore_res["items"]] == ["Invoice inv_01 Payment"]

    slash_res = _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "search": "path\\item", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "path\\item", "page": 1, "page_size": 8},
    )
    assert [item["description"] for item in slash_res["items"]] == ["Backslash path\\item sale"]

    # E. Operating income, operating expense, and cash movement filters across pages
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "entry_scope": "operating", "type": "income", "page": 2, "page_size": 5},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "operating", "tx_type": "income", "page": 2, "page_size": 5},
    )
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "entry_scope": "operating", "type": "expense", "page": 2, "page_size": 5},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "operating", "tx_type": "expense", "page": 2, "page_size": 5},
    )
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "entry_scope": "cash_movement", "page": 2, "page_size": 6},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "cash_movement", "page": 2, "page_size": 6},
    )

    # F. Individual bank and owner movement subtypes
    for kind in ("bank_withdrawal", "owner_contribution", "bank_deposit", "owner_withdrawal"):
        _assert_matches_oracle(
            owner_a_records,
            params={"business_date": primary_date, "entry_scope": "cash_movement", "entry_kind": kind, "page": 1, "page_size": 8},
            oracle_kwargs={"business_date": primary_date, "entry_scope": "cash_movement", "entry_kind": kind, "page": 1, "page_size": 8},
        )

    # G. Combined payment method and classification filters
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "entry_scope": "operating", "type": "income", "payment_method": "mobile_money", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "operating", "tx_type": "income", "payment_method": "mobile_money", "page": 1, "page_size": 8},
    )
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "entry_scope": "operating", "type": "expense", "digital_only": True, "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "operating", "tx_type": "expense", "digital_only": True, "page": 1, "page_size": 8},
    )
    _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "entry_scope": "cash_movement", "payment_method": "cash", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "cash_movement", "payment_method": "cash", "page": 1, "page_size": 8},
    )
    # Cash movements with digital payment returns 0 items cleanly
    empty_mv = _assert_matches_oracle(
        owner_a_records,
        params={"business_date": primary_date, "entry_scope": "cash_movement", "payment_method": "mobile_money", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "cash_movement", "payment_method": "mobile_money", "page": 1, "page_size": 8},
    )
    assert empty_mv["total"] == 0
    assert empty_mv["total_pages"] == 1

    # L. Authenticated business-owner isolation during search, filtering, and pagination
    _login_and_get_csrf(client, email="list_owner_b@example.com")
    _assert_matches_oracle(
        owner_b_records,
        params={"business_date": primary_date, "search": "roast", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "search": "roast", "page": 1, "page_size": 8},
    )
    _assert_matches_oracle(
        owner_b_records,
        params={"business_date": primary_date, "entry_scope": "operating", "type": "income", "payment_method": "mobile_money", "page": 1, "page_size": 2},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "operating", "tx_type": "income", "payment_method": "mobile_money", "page": 1, "page_size": 2},
    )
    _assert_matches_oracle(
        owner_b_records,
        params={"business_date": primary_date, "entry_scope": "cash_movement", "entry_kind": "bank_deposit", "page": 1, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "entry_scope": "cash_movement", "entry_kind": "bank_deposit", "page": 1, "page_size": 8},
    )

    # J. Valid pagination metadata after deleting the final record of a trailing page (33 -> 32 with page_size=8)
    csrf_a = _login_and_get_csrf(client, email="list_owner_a@example.com")
    trailing_page_before = client.get(
        "/api/transactions",
        params={"business_date": primary_date, "page": 5, "page_size": 8},
    ).json()
    assert trailing_page_before["total"] == 33
    assert trailing_page_before["total_pages"] == 5
    assert len(trailing_page_before["items"]) == 1
    final_record_id = trailing_page_before["items"][0]["id"]

    del_resp = client.delete(
        f"/api/transactions/{final_record_id}",
        headers={"X-CSRF-Token": csrf_a},
    )
    assert del_resp.status_code == 204
    remaining_a_records = [r for r in owner_a_records if r["id"] != final_record_id]

    trailing_page_after = _assert_matches_oracle(
        remaining_a_records,
        params={"business_date": primary_date, "page": 5, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "page": 5, "page_size": 8},
    )
    assert trailing_page_after["total"] == 32
    assert trailing_page_after["total_pages"] == 4
    assert trailing_page_after["items"] == []

    clamped_page = _assert_matches_oracle(
        remaining_a_records,
        params={"business_date": primary_date, "page": 4, "page_size": 8},
        oracle_kwargs={"business_date": primary_date, "page": 4, "page_size": 8},
    )
    assert len(clamped_page["items"]) == 8

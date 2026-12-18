import pytest
from sqlalchemy import text

import app.core.database as app_database
from tests.db_config import (
    TestDatabaseConfigError,
    resolve_test_database_url,
    validate_test_database_url,
)


def test_missing_or_blank_test_database_url_fails_safely() -> None:
    dev_url = "postgresql+psycopg://devuser:devpass@localhost:5432/bizledger"

    for missing in (None, "", "   "):
        with pytest.raises(TestDatabaseConfigError, match="TEST_DATABASE_URL is required"):
            validate_test_database_url(missing, dev_url)


def test_non_postgres_or_invalid_test_database_url_rejected_without_leaking_secret() -> None:
    dev_url = "postgresql+psycopg://devuser:devpass@localhost:5432/bizledger"

    with pytest.raises(TestDatabaseConfigError, match="non-PostgreSQL"):
        validate_test_database_url("sqlite:///./test.db", dev_url)

    with pytest.raises(TestDatabaseConfigError, match="postgres://"):
        validate_test_database_url(
            "postgres://u:super-secret-password@localhost:5432/bizledger_test",
            dev_url,
        )

    with pytest.raises(TestDatabaseConfigError) as exc_info:
        validate_test_database_url("not-a-valid-url://secret-token", dev_url)
    assert "super-secret-password" not in str(exc_info.value)
    assert "secret-token" not in str(exc_info.value)

    with pytest.raises(TestDatabaseConfigError, match="database name"):
        validate_test_database_url("postgresql+psycopg://u:p@localhost:5432/", dev_url)


@pytest.mark.parametrize(
    "unsafe_test_url",
    [
        "postgresql+psycopg://devuser:devpass@localhost:5432/bizledger",
        "postgresql://devuser:devpass@localhost:5432/bizledger",
        "postgresql+psycopg://other:otherpass@127.0.0.1:5432/bizledger",
        "postgresql+psycopg://devuser:devpass@[::1]/bizledger",
        "postgresql+psycopg://devuser:devpass@localhost/bizledger?sslmode=require",
    ],
)
def test_same_database_as_dev_url_is_rejected(unsafe_test_url: str) -> None:
    dev_url = "postgresql+psycopg://devuser:devpass@localhost:5432/bizledger"

    with pytest.raises(TestDatabaseConfigError, match="same PostgreSQL database as DATABASE_URL") as exc_info:
        validate_test_database_url(unsafe_test_url, dev_url)
    assert "devpass" not in str(exc_info.value)
    assert "otherpass" not in str(exc_info.value)


def test_legacy_postgres_dev_url_still_blocks_equivalent_test_url() -> None:
    dev_url = "postgres://devuser:devpass@localhost:5432/bizledger"
    test_url = "postgresql+psycopg://devuser:devpass@127.0.0.1:5432/bizledger"

    with pytest.raises(TestDatabaseConfigError, match="same PostgreSQL database"):
        validate_test_database_url(test_url, dev_url)


def test_isolated_test_database_url_is_accepted() -> None:
    dev_url = "postgresql+psycopg://devuser:devpass@localhost:5432/bizledger"

    same_host_different_db = "postgresql+psycopg://devuser:devpass@localhost:5432/bizledger_test"
    assert validate_test_database_url(same_host_different_db, dev_url) == same_host_different_db

    different_port_same_name = "postgresql+psycopg://devuser:devpass@localhost:5433/bizledger"
    assert validate_test_database_url(different_port_same_name, dev_url) == different_port_same_name


def test_resolve_test_database_url_never_falls_back_to_database_url(monkeypatch) -> None:
    monkeypatch.delenv("TEST_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://devuser:devpass@localhost:5432/bizledger")

    with pytest.raises(TestDatabaseConfigError, match="TEST_DATABASE_URL is required"):
        resolve_test_database_url(dotenv_path=None)

    monkeypatch.setenv("TEST_DATABASE_URL", "postgresql+psycopg://devuser:devpass@127.0.0.1/bizledger")
    with pytest.raises(TestDatabaseConfigError, match="same PostgreSQL database"):
        resolve_test_database_url(dotenv_path=None)


def test_dev_database_access_is_actively_blocked_during_tests() -> None:
    with pytest.raises(RuntimeError, match="Blocked attempt to instantiate developer SessionLocal"):
        app_database.SessionLocal()

    with pytest.raises(RuntimeError, match="Blocked attempt to connect to developer DATABASE_URL"):
        with app_database.engine.connect() as conn:
            conn.execute(text("SELECT 1"))

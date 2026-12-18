from collections.abc import Generator
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

import app.core.database as app_database
from app.core.database import get_db
from app.main import app
from tests.db_config import resolve_test_database_url

_BACKEND_DIR = Path(__file__).resolve().parent.parent
_MIGRATION_LOCK_ID = 84729103


@pytest.fixture(autouse=True, scope="session")
def _block_dev_database_access() -> Generator[None, None, None]:
    """Ensure no test can ever open a connection or session against developer DATABASE_URL."""
    dev_engine = app_database.engine
    original_session_local = app_database.SessionLocal
    dev_engine.dispose()

    def _deny_dev_connect(*_args, **_kwargs) -> None:
        raise RuntimeError(
            "Blocked attempt to connect to developer DATABASE_URL during tests. "
            "Use TEST_DATABASE_URL and the isolated test database fixtures."
        )

    def _deny_dev_session(*_args, **_kwargs) -> Session:
        raise RuntimeError(
            "Blocked attempt to instantiate developer SessionLocal during tests. "
            "Use db_session or test_session_factory bound to TEST_DATABASE_URL."
        )

    event.listen(dev_engine, "do_connect", _deny_dev_connect)
    app_database.SessionLocal = _deny_dev_session  # type: ignore[assignment]
    try:
        yield
    finally:
        if event.contains(dev_engine, "do_connect", _deny_dev_connect):
            event.remove(dev_engine, "do_connect", _deny_dev_connect)
        app_database.SessionLocal = original_session_local


def _ensure_test_schema(engine: Engine) -> None:
    """Apply Alembic migrations to the isolated test database under an advisory lock."""
    alembic_cfg = Config(str(_BACKEND_DIR / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(_BACKEND_DIR / "alembic"))

    with engine.connect() as conn:
        conn.execute(text("SELECT pg_advisory_lock(:lock_id)"), {"lock_id": _MIGRATION_LOCK_ID})
        conn.commit()
        try:
            alembic_cfg.attributes["connection"] = conn
            command.upgrade(alembic_cfg, "head")
        finally:
            conn.rollback()
            conn.execute(text("SELECT pg_advisory_unlock(:lock_id)"), {"lock_id": _MIGRATION_LOCK_ID})
            conn.commit()


@pytest.fixture(scope="session")
def test_engine() -> Generator[Engine, None, None]:
    """Create and migrate an isolated PostgreSQL engine bound strictly to TEST_DATABASE_URL."""
    test_url = resolve_test_database_url()
    engine = create_engine(test_url, pool_pre_ping=True)
    try:
        _ensure_test_schema(engine)
        yield engine
    finally:
        engine.dispose()


@pytest.fixture(scope="session")
def test_session_factory(test_engine: Engine) -> sessionmaker[Session]:
    """Dedicated session factory bound exclusively to the isolated test database."""
    return sessionmaker(
        autocommit=False,
        autoflush=False,
        bind=test_engine,
    )


@pytest.fixture()
def db_session(
    test_engine: Engine,
    test_session_factory: sessionmaker[Session],
) -> Generator[Session, None, None]:
    """Provide an isolated PostgreSQL session rolled back after each test."""
    connection = test_engine.connect()
    outer_tx = connection.begin()
    session = test_session_factory(bind=connection)
    nested = connection.begin_nested()

    @event.listens_for(session, "after_transaction_end")
    def _restart_savepoint(sess, transaction):
        nonlocal nested
        if transaction.nested and not transaction._parent.nested:
            nested = connection.begin_nested()

    try:
        yield session
    finally:
        session.close()
        if outer_tx.is_active:
            outer_tx.rollback()
        connection.close()


@pytest.fixture()
def client(db_session: Session) -> Generator[TestClient, None, None]:
    """FastAPI TestClient bound to the rolled-back isolated PostgreSQL test session."""

    def _override_get_db() -> Generator[Session, None, None]:
        yield db_session

    app.dependency_overrides[get_db] = _override_get_db
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()

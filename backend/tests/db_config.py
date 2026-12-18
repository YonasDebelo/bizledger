import os
from pathlib import Path

from dotenv import dotenv_values
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError

from app.core.config import get_settings

_LOCAL_HOSTS = {"", "localhost", "127.0.0.1", "::1", "0.0.0.0"}
_BACKEND_DIR = Path(__file__).resolve().parent.parent


class TestDatabaseConfigError(RuntimeError):
    """Raised when TEST_DATABASE_URL is missing, invalid, or points to DATABASE_URL."""

    __test__ = False


def _normalize_pg_identity(url: URL) -> tuple[str, int, str]:
    """Extract a canonical (host, port, database) tuple for PostgreSQL equivalence checks."""
    socket_host = url.query.get("host")
    raw_host = socket_host if isinstance(socket_host, str) and socket_host else (url.host or "")
    host = raw_host.strip().lower().rstrip(".")
    if host in _LOCAL_HOSTS:
        host = "__local__"
    port = url.port or 5432
    db_name = (url.database or "").strip("/")
    return host, port, db_name


def validate_test_database_url(test_url: str | None, dev_url: str | None) -> str:
    """
    Validate that TEST_DATABASE_URL is explicitly configured, uses PostgreSQL,
    and does not resolve to the same database as DATABASE_URL.
    """
    if test_url is None or not test_url.strip():
        raise TestDatabaseConfigError(
            "TEST_DATABASE_URL is required for database-backed tests and must point to an "
            "isolated PostgreSQL database (refusing to fall back to DATABASE_URL)."
        )

    cleaned_test_url = test_url.strip()
    try:
        parsed_test = make_url(cleaned_test_url)
    except ArgumentError as exc:
        raise TestDatabaseConfigError(
            "TEST_DATABASE_URL is not a valid SQLAlchemy database URL."
        ) from exc

    if parsed_test.drivername == "postgres":
        raise TestDatabaseConfigError(
            "TEST_DATABASE_URL must use 'postgresql+psycopg://' or 'postgresql://' "
            "(the 'postgres://' scheme is not supported)."
        )

    if parsed_test.drivername not in {"postgresql", "postgresql+psycopg"}:
        raise TestDatabaseConfigError(
            "TEST_DATABASE_URL must point to a PostgreSQL database "
            "('postgresql+psycopg://' or 'postgresql://'); non-PostgreSQL backends are not supported."
        )

    db_name = (parsed_test.database or "").strip("/")
    if not db_name:
        raise TestDatabaseConfigError(
            "TEST_DATABASE_URL must specify a PostgreSQL database name."
        )

    if dev_url and dev_url.strip():
        try:
            parsed_dev = make_url(dev_url.strip())
        except ArgumentError:
            parsed_dev = None

        if (
            parsed_dev is not None
            and parsed_dev.get_backend_name() in {"postgresql", "postgres"}
            and _normalize_pg_identity(parsed_test) == _normalize_pg_identity(parsed_dev)
        ):
            raise TestDatabaseConfigError(
                f"Unsafe TEST_DATABASE_URL: target database '{db_name}' resolves to the same "
                "PostgreSQL database as DATABASE_URL. Configure a separate isolated test database."
            )

    return cleaned_test_url


def resolve_test_database_url(*, dotenv_path: Path | None = _BACKEND_DIR / ".env") -> str:
    """Resolve and validate TEST_DATABASE_URL from environment or .env without DATABASE_URL fallback."""
    if "TEST_DATABASE_URL" in os.environ:
        raw_test_url: str | None = os.environ.get("TEST_DATABASE_URL")
    elif dotenv_path is not None and dotenv_path.is_file():
        raw_test_url = dotenv_values(dotenv_path).get("TEST_DATABASE_URL")
    else:
        raw_test_url = None

    dev_url = os.environ.get("DATABASE_URL")
    if not dev_url:
        if dotenv_path is not None and dotenv_path.is_file():
            dev_url = dotenv_values(dotenv_path).get("DATABASE_URL")
        if not dev_url:
            dev_url = get_settings().DATABASE_URL

    return validate_test_database_url(raw_test_url, dev_url)

import json

from pydantic import ValidationError
import pytest

from app.core.config import Settings

_STRONG_PROD_SECRET = "prod-secret-key-with-at-least-thirty-two-characters"
_VALID_PROD_DB = "postgresql+psycopg://bizapp:super-secret-db-pass@db.internal:5432/bizledger"
_VALID_PROD_CORS = ["https://app.bizledger.example"]
_VALID_PROD_HOSTS = ["api.bizledger.example"]


def test_valid_development_settings(monkeypatch) -> None:
    for var in ("ENV", "DATABASE_URL", "JWT_SECRET_KEY", "CORS_ORIGINS", "ALLOWED_HOSTS", "TRUSTED_PROXIES"):
        monkeypatch.delenv(var, raising=False)

    settings = Settings(_env_file=None)
    assert settings.ENV == "development"
    assert settings.is_development is True
    assert settings.is_testing is False
    assert settings.is_production is False
    assert settings.effective_cookie_secure is False
    assert settings.DATABASE_URL.startswith("postgresql+psycopg://")
    assert settings.CORS_ORIGINS == ["http://localhost:5173", "http://127.0.0.1:5173"]
    assert settings.ALLOWED_HOSTS == ["localhost", "127.0.0.1", "[::1]", "testserver"]
    assert settings.TRUSTED_PROXIES == []


def test_valid_testing_settings(monkeypatch) -> None:
    for var in ("ENV", "DATABASE_URL", "JWT_SECRET_KEY", "CORS_ORIGINS", "ALLOWED_HOSTS", "TRUSTED_PROXIES"):
        monkeypatch.delenv(var, raising=False)

    settings = Settings(_env_file=None, ENV="  Testing ")
    assert settings.ENV == "testing"
    assert settings.is_testing is True
    assert settings.is_production is False
    assert settings.effective_cookie_secure is False


@pytest.mark.parametrize(
    ("raw_db_url", "expected_prefix"),
    [
        (
            "postgres://bizapp:p%40ss@db.prod.internal:5432/bizledger?sslmode=require",
            "postgresql+psycopg://bizapp:p%40ss@db.prod.internal:5432/bizledger?sslmode=require",
        ),
        (
            "postgresql://bizapp:p%40ss@db.prod.internal:5432/bizledger",
            "postgresql+psycopg://bizapp:p%40ss@db.prod.internal:5432/bizledger",
        ),
        (
            "postgresql+psycopg://bizapp:p%40ss@db.prod.internal:5432/bizledger",
            "postgresql+psycopg://bizapp:p%40ss@db.prod.internal:5432/bizledger",
        ),
    ],
)
def test_valid_production_settings_and_database_url_normalization(
    raw_db_url: str,
    expected_prefix: str,
) -> None:
    settings = Settings(
        _env_file=None,
        ENV="PRODUCTION",
        DATABASE_URL=raw_db_url,
        JWT_SECRET_KEY=_STRONG_PROD_SECRET,
        COOKIE_SECURE=False,
        CORS_ORIGINS=["https://APP.BizLedger.Example/", "https://www.bizledger.example"],
        ALLOWED_HOSTS=_VALID_PROD_HOSTS,
    )
    assert settings.ENV == "production"
    assert settings.is_production is True
    assert settings.effective_cookie_secure is True
    assert settings.DATABASE_URL == expected_prefix
    assert settings.CORS_ORIGINS == [
        "https://app.bizledger.example",
        "https://www.bizledger.example",
    ]


@pytest.mark.parametrize("bad_env", ["", "   ", "prod", "dev", "test", "staging"])
def test_unknown_environment_values_rejected(bad_env: str) -> None:
    with pytest.raises(ValidationError, match="ENV must be one of"):
        Settings(_env_file=None, ENV=bad_env)


def test_missing_production_database_configuration_rejected(monkeypatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(ValidationError, match="DATABASE_URL must be explicitly configured"):
        Settings(
            _env_file=None,
            ENV="production",
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )


def test_missing_production_jwt_secret_rejected(monkeypatch) -> None:
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    with pytest.raises(ValidationError, match="JWT_SECRET_KEY must be explicitly set"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )


@pytest.mark.parametrize(
    "bad_db_url",
    [
        "",
        "   ",
        "not-a-url://user:secret-password@host/db",
        "postgresql+psycopg://user:secret-password@db.internal:5432/",
        "postgresql+psycopg://user:secret-password@db.internal:5432",
        "postgresql+psycopg://user:secret-password@db.internal:5432/bizledger/",
        "postgresql+psycopg://user:secret-password@db.internal:5432//bizledger",
        "postgresql+psycopg://user:secret-password@db.internal:5432/   ",
        "postgresql+psycopg://user:secret-password@db.internal:0/bizledger",
        "postgresql+psycopg://user:secret-password@db.internal:65536/bizledger",
        "postgresql+psycopg://user:secret-password@db.internal:99999/bizledger",
    ],
)
def test_invalid_database_urls_rejected_without_leaking_credentials(bad_db_url: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        Settings(_env_file=None, ENV="development", DATABASE_URL=bad_db_url)
    assert "secret-password" not in str(exc_info.value)


@pytest.mark.parametrize(
    "unsupported_db_url",
    [
        "sqlite:///./bizledger.db",
        "mysql+pymysql://user:secret-password@db.internal:3306/bizledger",
        "postgresql+psycopg2://user:secret-password@db.internal:5432/bizledger",
        "postgresql+asyncpg://user:secret-password@db.internal:5432/bizledger",
    ],
)
def test_unsupported_database_schemes_rejected_without_leaking_credentials(
    unsupported_db_url: str,
) -> None:
    with pytest.raises(ValidationError, match="supported PostgreSQL scheme") as exc_info:
        Settings(_env_file=None, ENV="development", DATABASE_URL=unsupported_db_url)
    assert "secret-password" not in str(exc_info.value)


@pytest.mark.parametrize(
    "local_prod_db_url",
    [
        "postgresql+psycopg://user:secret-db-pass@localhost:5432/bizledger",
        "postgres://user:secret-db-pass@LOCALHOST/bizledger",
        "postgresql://user:secret-db-pass@sub.localhost:5432/bizledger",
        "postgresql+psycopg://user:secret-db-pass@127.0.0.1:5432/bizledger",
        "postgresql+psycopg://user:secret-db-pass@127.0.1.1:5432/bizledger",
        "postgresql+psycopg://user:secret-db-pass@[::1]:5432/bizledger",
        "postgresql+psycopg://user:secret-db-pass@0.0.0.0:5432/bizledger",
        "postgresql+psycopg://user:secret-db-pass@db.local:5432/bizledger",
        "postgresql+psycopg:///bizledger",
        "postgresql+psycopg://user:secret-db-pass@db.internal:5432/bizledger?host=/var/run/postgresql",
        "postgresql+psycopg://user:secret-db-pass@localhost:5432/bizledger?host=db.internal",
    ],
)
def test_localhost_and_loopback_production_database_urls_rejected(local_prod_db_url: str) -> None:
    with pytest.raises(ValidationError, match="production") as exc_info:
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=local_prod_db_url,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )
    assert "secret-db-pass" not in str(exc_info.value)


def test_missing_or_empty_production_cors_origins_rejected(monkeypatch) -> None:
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    with pytest.raises(ValidationError, match="CORS_ORIGINS must be explicitly configured"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )

    with pytest.raises(ValidationError, match="at least one explicit origin"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=[],
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )


@pytest.mark.parametrize(
    "unsafe_origins",
    [
        ["*"],
        ["http://app.bizledger.example"],
        ["https://localhost:5173"],
        ["https://sub.localhost"],
        ["https://127.0.0.1:5173"],
        ["https://[::1]:5173"],
        ["https://bizledger.local"],
        ["https://app.bizledger.example/path"],
        ["https://user:secret-cors-pass@app.bizledger.example"],
        ["https://app.bizledger.example:"],
        ["https://app.bizledger.example:abc"],
        ["https://app.bizledger.example:0"],
        ["https://app.bizledger.example:65536"],
        ["https://app.bizledger.example:99999"],
        ["https://app.bizledger.example?"],
        ["https://app.bizledger.example#"],
        ["https://app.bizledger.example/?foo=bar"],
        ["https://app.bizledger.example/#section"],
    ],
)
def test_unsafe_production_cors_origins_rejected(unsafe_origins: list[str]) -> None:
    with pytest.raises(ValidationError) as exc_info:
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=unsafe_origins,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )
    assert "secret-cors-pass" not in str(exc_info.value)


def test_credential_secrecy_across_validation_errors() -> None:
    secret_pw = "ultra-sensitive-db-password-999"
    secret_jwt = "ultra-sensitive-jwt-secret-999"

    with pytest.raises(ValidationError) as exc_info:
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=f"postgresql+psycopg://admin:{secret_pw}@localhost:5432/bizledger",
            JWT_SECRET_KEY=secret_jwt,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )

    rendered = str(exc_info.value)
    assert secret_pw not in rendered
    assert secret_jwt not in rendered


def test_production_cors_ipv6_default_port_and_deduplication() -> None:
    settings = Settings(
        _env_file=None,
        ENV="production",
        DATABASE_URL=_VALID_PROD_DB,
        JWT_SECRET_KEY=_STRONG_PROD_SECRET,
        CORS_ORIGINS=[
            "https://APP.BizLedger.Example:443/",
            "https://app.bizledger.example",
            "https://[2001:DB8::1]:8443/",
            "https://[2001:db8::1]:8443",
            "https://[2001:DB8::2]:443",
        ],
        ALLOWED_HOSTS=_VALID_PROD_HOSTS,
    )
    assert settings.CORS_ORIGINS == [
        "https://app.bizledger.example",
        "https://[2001:db8::1]:8443",
        "https://[2001:db8::2]",
    ]


def test_development_cors_normalizes_http_default_port_and_deduplicates() -> None:
    settings = Settings(
        _env_file=None,
        ENV="development",
        CORS_ORIGINS=[
            "http://LOCALHOST:80/",
            "http://localhost",
            "http://localhost:5173/",
        ],
    )
    assert settings.CORS_ORIGINS == [
        "http://localhost",
        "http://localhost:5173",
    ]


@pytest.mark.parametrize(
    "bad_secret",
    [
        " " * 32,
        " " + "x" * 31,
        " " + "x" * 32,
        "x" * 32 + " ",
        "\t" + "x" * 32,
        "x" * 32 + "\n",
    ],
)
def test_whitespace_production_jwt_secrets_rejected(bad_secret: str) -> None:
    with pytest.raises(ValidationError, match="JWT_SECRET_KEY"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=bad_secret,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        )


def test_production_settings_loaded_from_os_environment(monkeypatch) -> None:
    monkeypatch.setenv("ENV", "production")
    monkeypatch.setenv(
        "DATABASE_URL",
        "postgres://bizapp:p%40ss@db.os.internal:5432/bizledger?sslmode=require",
    )
    monkeypatch.setenv("JWT_SECRET_KEY", _STRONG_PROD_SECRET)
    monkeypatch.setenv(
        "CORS_ORIGINS",
        json.dumps(["https://App.Example.com:443/", "https://[2001:db8::10]:8443"]),
    )
    monkeypatch.setenv("ALLOWED_HOSTS", json.dumps(["API.Example.com", "api.example.com"]))

    settings = Settings(_env_file=None)
    assert settings.ENV == "production"
    assert settings.is_production is True
    assert settings.effective_cookie_secure is True
    assert (
        settings.DATABASE_URL
        == "postgresql+psycopg://bizapp:p%40ss@db.os.internal:5432/bizledger?sslmode=require"
    )
    assert settings.CORS_ORIGINS == [
        "https://app.example.com",
        "https://[2001:db8::10]:8443",
    ]
    assert settings.ALLOWED_HOSTS == ["api.example.com"]


def test_production_settings_loaded_from_dotenv_file(monkeypatch, tmp_path) -> None:
    for var in (
        "ENV",
        "DATABASE_URL",
        "JWT_SECRET_KEY",
        "CORS_ORIGINS",
        "ALLOWED_HOSTS",
        "COOKIE_SECURE",
    ):
        monkeypatch.delenv(var, raising=False)

    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                "ENV=production",
                "DATABASE_URL=postgresql://bizapp:p%40ss@db.dotenv.internal:5432/bizledger",
                f"JWT_SECRET_KEY={_STRONG_PROD_SECRET}",
                'CORS_ORIGINS=["https://env.bizledger.example:443","https://env.bizledger.example"]',
                'ALLOWED_HOSTS=["api.bizledger.example"]',
                "COOKIE_SECURE=false",
            ]
        ),
        encoding="utf-8",
    )

    settings = Settings(_env_file=env_file)
    assert settings.ENV == "production"
    assert settings.effective_cookie_secure is True
    assert (
        settings.DATABASE_URL
        == "postgresql+psycopg://bizapp:p%40ss@db.dotenv.internal:5432/bizledger"
    )
    assert settings.CORS_ORIGINS == ["https://env.bizledger.example"]
    assert settings.ALLOWED_HOSTS == ["api.bizledger.example"]


def test_missing_or_unsafe_production_allowed_hosts_rejected(monkeypatch) -> None:
    monkeypatch.delenv("ALLOWED_HOSTS", raising=False)
    with pytest.raises(ValidationError, match="ALLOWED_HOSTS must be explicitly configured"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
        )

    for bad_hosts in (
        [],
        [""],
        ["*"],
        ["*.bizledger.example"],
        ["https://api.bizledger.example"],
        ["api.bizledger.example/path"],
        ["api.bizledger.example:8000"],
        ["localhost"],
        ["127.0.0.1"],
        ["[::1]"],
        ["[0:0:0:0:0:0:0:1]"],
        ["testserver"],
        ["api.local"],
    ):
        with pytest.raises(ValidationError):
            Settings(
                _env_file=None,
                ENV="production",
                DATABASE_URL=_VALID_PROD_DB,
                JWT_SECRET_KEY=_STRONG_PROD_SECRET,
                CORS_ORIGINS=_VALID_PROD_CORS,
                ALLOWED_HOSTS=bad_hosts,
            )


def test_allowed_hosts_ipv6_canonicalization_and_deduplication() -> None:
    settings = Settings(
        _env_file=None,
        ENV="production",
        DATABASE_URL=_VALID_PROD_DB,
        JWT_SECRET_KEY=_STRONG_PROD_SECRET,
        CORS_ORIGINS=_VALID_PROD_CORS,
        ALLOWED_HOSTS=[
            "[2001:0DB8:0000:0000:0000:0000:0000:0001]",
            "[2001:db8::1]",
            "API.BizLedger.Example",
        ],
    )
    assert settings.ALLOWED_HOSTS == ["[2001:db8::1]", "api.bizledger.example"]


def test_trusted_proxies_validation() -> None:
    settings = Settings(
        _env_file=None,
        ENV="production",
        DATABASE_URL=_VALID_PROD_DB,
        JWT_SECRET_KEY=_STRONG_PROD_SECRET,
        CORS_ORIGINS=_VALID_PROD_CORS,
        ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        TRUSTED_PROXIES=[
            "127.0.0.1",
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.1.0/24",
            "172.18.0.0/16",
            "127.0.0.1",
            "::1",
            "2001:db8::/32",
            "fd00:1234::/48",
            "::ffff:10.0.0.0/104",
        ],
    )
    assert settings.TRUSTED_PROXIES == [
        "127.0.0.1",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.1.0/24",
        "172.18.0.0/16",
        "::1",
        "2001:db8::/32",
        "fd00:1234::/48",
        "::ffff:10.0.0.0/104",
    ]

    for bad_proxies in (
        ["*"],
        ["0.0.0.0/0"],
        ["0.0.0.0/1"],
        ["0.0.0.0/7"],
        ["::/0"],
        ["::/16"],
        ["::/31"],
        ["::ffff:0.0.0.0/96"],
        ["::ffff:0.0.0.0/97"],
        ["::ffff:0.0.0.0/103"],
        [""],
        ["not-an-ip"],
        ["proxy.internal"],
    ):
        with pytest.raises(ValidationError):
            Settings(
                _env_file=None,
                ENV="development",
                TRUSTED_PROXIES=bad_proxies,
            )

import json

from pydantic import SecretStr, ValidationError
import pytest

from app.core.config import Settings

_STRONG_PROD_SECRET = "prod-secret-key-with-at-least-thirty-two-characters"
_STRONG_PROD_HMAC_SECRET = "prod-hmac-secret-key-with-at-least-thirty-two-chars"
_VALID_PROD_DB = "postgresql+psycopg://bizapp:super-secret-db-pass@db.internal:5432/bizledger"
_VALID_PROD_REDIS = "rediss://redisuser:super-secret-redis-pass@redis.internal:6379/0"
_VALID_PROD_CORS = ["https://app.bizledger.example"]
_VALID_PROD_HOSTS = ["api.bizledger.example"]


def _prod_rate_limit_kwargs(**overrides) -> dict:
    params = {
        "RATE_LIMIT_ENABLED": True,
        "REDIS_URL": _VALID_PROD_REDIS,
        "RATE_LIMIT_HMAC_SECRET": _STRONG_PROD_HMAC_SECRET,
    }
    params.update(overrides)
    return params


def test_valid_development_settings(monkeypatch) -> None:
    for var in (
        "ENV",
        "DATABASE_URL",
        "JWT_SECRET_KEY",
        "CORS_ORIGINS",
        "ALLOWED_HOSTS",
        "TRUSTED_PROXIES",
        "RATE_LIMIT_ENABLED",
        "REDIS_URL",
        "RATE_LIMIT_HMAC_SECRET",
    ):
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
    assert settings.RATE_LIMIT_ENABLED is False
    assert settings.REDIS_URL is None
    assert settings.RATE_LIMIT_HMAC_SECRET is None
    assert settings.LOGIN_IP_LIMIT == 15
    assert settings.LOGIN_IP_WINDOW_SECONDS == 60
    assert settings.LOGIN_ACCOUNT_IP_FAILURE_LIMIT == 5
    assert settings.LOGIN_ACCOUNT_IP_WINDOW_SECONDS == 900
    assert settings.REGISTER_IP_LIMIT == 5
    assert settings.REGISTER_IP_WINDOW_SECONDS == 900
    assert settings.REDIS_CONNECT_TIMEOUT_SECONDS == 1.0
    assert settings.REDIS_SOCKET_TIMEOUT_SECONDS == 1.0
    assert settings.LOGIN_RESERVATION_LEASE_SECONDS == 120


def test_valid_testing_settings(monkeypatch) -> None:
    for var in (
        "ENV",
        "DATABASE_URL",
        "JWT_SECRET_KEY",
        "CORS_ORIGINS",
        "ALLOWED_HOSTS",
        "TRUSTED_PROXIES",
        "RATE_LIMIT_ENABLED",
        "REDIS_URL",
        "RATE_LIMIT_HMAC_SECRET",
    ):
        monkeypatch.delenv(var, raising=False)

    settings = Settings(_env_file=None, ENV="  Testing ")
    assert settings.ENV == "testing"
    assert settings.is_testing is True
    assert settings.is_production is False
    assert settings.effective_cookie_secure is False
    assert settings.RATE_LIMIT_ENABLED is False
    assert settings.REDIS_URL is None
    assert settings.RATE_LIMIT_HMAC_SECRET is None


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
        **_prod_rate_limit_kwargs(),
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
            **_prod_rate_limit_kwargs(),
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
            **_prod_rate_limit_kwargs(),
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
            **_prod_rate_limit_kwargs(),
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
            **_prod_rate_limit_kwargs(),
        )

    with pytest.raises(ValidationError, match="at least one explicit origin"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=[],
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
            **_prod_rate_limit_kwargs(),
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
            **_prod_rate_limit_kwargs(),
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
            **_prod_rate_limit_kwargs(),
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
        **_prod_rate_limit_kwargs(),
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
            **_prod_rate_limit_kwargs(),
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
    monkeypatch.setenv("RATE_LIMIT_ENABLED", "true")
    monkeypatch.setenv("REDIS_URL", _VALID_PROD_REDIS)
    monkeypatch.setenv("RATE_LIMIT_HMAC_SECRET", _STRONG_PROD_HMAC_SECRET)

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
    assert settings.RATE_LIMIT_ENABLED is True
    assert isinstance(settings.REDIS_URL, SecretStr)
    assert settings.REDIS_URL.get_secret_value() == _VALID_PROD_REDIS
    assert settings.RATE_LIMIT_HMAC_SECRET is not None
    assert settings.RATE_LIMIT_HMAC_SECRET.get_secret_value() == _STRONG_PROD_HMAC_SECRET


def test_production_settings_loaded_from_dotenv_file(monkeypatch, tmp_path) -> None:
    for var in (
        "ENV",
        "DATABASE_URL",
        "JWT_SECRET_KEY",
        "CORS_ORIGINS",
        "ALLOWED_HOSTS",
        "COOKIE_SECURE",
        "RATE_LIMIT_ENABLED",
        "REDIS_URL",
        "RATE_LIMIT_HMAC_SECRET",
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
                "RATE_LIMIT_ENABLED=true",
                f"REDIS_URL={_VALID_PROD_REDIS}",
                f"RATE_LIMIT_HMAC_SECRET={_STRONG_PROD_HMAC_SECRET}",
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
    assert settings.RATE_LIMIT_ENABLED is True
    assert isinstance(settings.REDIS_URL, SecretStr)
    assert settings.REDIS_URL.get_secret_value() == _VALID_PROD_REDIS
    assert isinstance(settings.RATE_LIMIT_HMAC_SECRET, SecretStr)
    assert settings.RATE_LIMIT_HMAC_SECRET.get_secret_value() == _STRONG_PROD_HMAC_SECRET


def test_missing_or_unsafe_production_allowed_hosts_rejected(monkeypatch) -> None:
    monkeypatch.delenv("ALLOWED_HOSTS", raising=False)
    with pytest.raises(ValidationError, match="ALLOWED_HOSTS must be explicitly configured"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            **_prod_rate_limit_kwargs(),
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
                **_prod_rate_limit_kwargs(),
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
        **_prod_rate_limit_kwargs(),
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
        **_prod_rate_limit_kwargs(),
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


def test_non_prod_optional_redis_and_rate_limit_settings_accepted() -> None:
    for env_name in ("development", "testing"):
        s = Settings(
            _env_file=None,
            ENV=env_name,
            RATE_LIMIT_ENABLED=True,
            REDIS_URL="redis://redisuser:dev-redis-pw@localhost:6379/2",
            RATE_LIMIT_HMAC_SECRET="dev-dummy-hmac-secret",
        )
        assert s.RATE_LIMIT_ENABLED is True
        assert isinstance(s.REDIS_URL, SecretStr)
        assert s.REDIS_URL.get_secret_value() == "redis://redisuser:dev-redis-pw@localhost:6379/2"
        assert "dev-redis-pw" not in repr(s)
        assert "dev-redis-pw" not in str(s)
        assert "dev-redis-pw" not in str(s.model_dump())
        assert s.RATE_LIMIT_HMAC_SECRET is not None
        assert s.RATE_LIMIT_HMAC_SECRET.get_secret_value() == "dev-dummy-hmac-secret"
        assert "dev-dummy-hmac-secret" not in repr(s.RATE_LIMIT_HMAC_SECRET)


def test_production_rate_limit_enablement_and_secret_requirements(monkeypatch) -> None:
    for var in ("RATE_LIMIT_ENABLED", "REDIS_URL", "RATE_LIMIT_HMAC_SECRET"):
        monkeypatch.delenv(var, raising=False)

    # Missing RATE_LIMIT_ENABLED in production -> rejected
    with pytest.raises(ValidationError, match="RATE_LIMIT_ENABLED"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
            REDIS_URL=_VALID_PROD_REDIS,
            RATE_LIMIT_HMAC_SECRET=_STRONG_PROD_HMAC_SECRET,
        )

    # Explicit RATE_LIMIT_ENABLED=False in production -> rejected
    with pytest.raises(ValidationError, match="RATE_LIMIT_ENABLED"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
            RATE_LIMIT_ENABLED=False,
            REDIS_URL=_VALID_PROD_REDIS,
            RATE_LIMIT_HMAC_SECRET=_STRONG_PROD_HMAC_SECRET,
        )

    # Missing REDIS_URL in production -> rejected
    with pytest.raises(ValidationError, match="REDIS_URL"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
            RATE_LIMIT_ENABLED=True,
            RATE_LIMIT_HMAC_SECRET=_STRONG_PROD_HMAC_SECRET,
        )

    # Missing RATE_LIMIT_HMAC_SECRET in production -> rejected
    with pytest.raises(ValidationError, match="RATE_LIMIT_HMAC_SECRET"):
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
            RATE_LIMIT_ENABLED=True,
            REDIS_URL=_VALID_PROD_REDIS,
        )

    # Short, whitespace-only, whitespace-padded, or identical-to-JWT HMAC secrets -> rejected
    for bad_hmac in (
        "",
        "   ",
        "short-hmac-secret",
        " " * 32,
        " " + "h" * 32,
        "h" * 32 + "\n",
        _STRONG_PROD_SECRET,
    ):
        with pytest.raises(ValidationError, match="RATE_LIMIT_HMAC_SECRET") as exc_info:
            Settings(
                _env_file=None,
                ENV="production",
                DATABASE_URL=_VALID_PROD_DB,
                JWT_SECRET_KEY=_STRONG_PROD_SECRET,
                CORS_ORIGINS=_VALID_PROD_CORS,
                ALLOWED_HOSTS=_VALID_PROD_HOSTS,
                RATE_LIMIT_ENABLED=True,
                REDIS_URL=_VALID_PROD_REDIS,
                RATE_LIMIT_HMAC_SECRET=bad_hmac,
            )
        if bad_hmac.strip():
            assert bad_hmac not in str(exc_info.value)


@pytest.mark.parametrize(
    "bad_redis_url",
    [
        "",
        "   ",
        "http://user:secret-redis-pw@redis.internal:6379/0",
        "postgresql://user:secret-redis-pw@redis.internal:5432/0",
        "redis:///0",
        "redis://:6379/0",
        "redis://user:secret-redis-pw@redis.internal:/0",
        "redis://user:secret-redis-pw@redis.internal:abc/0",
        "redis://user:secret-redis-pw@redis.internal:0/0",
        "redis://user:secret-redis-pw@redis.internal:65536/0",
        "redis://user:secret-redis-pw@redis.internal:6379/not-an-index",
        "redis://user:secret-redis-pw@redis.internal:6379//0",
    ],
)
def test_invalid_redis_urls_rejected_without_leaking_credentials(bad_redis_url: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        Settings(_env_file=None, ENV="development", REDIS_URL=bad_redis_url)
    assert "secret-redis-pw" not in str(exc_info.value)


@pytest.mark.parametrize(
    "unsafe_prod_redis_url",
    [
        "redis://user:secret-redis-pw@redis.internal:6379/0",
        "rediss://user:secret-redis-pw@localhost:6379/0",
        "rediss://user:secret-redis-pw@127.0.0.1:6379/0",
        "rediss://user:secret-redis-pw@[::1]:6379/0",
        "rediss://user:secret-redis-pw@0.0.0.0:6379/0",
        "rediss://user:secret-redis-pw@redis.local:6379/0",
        "rediss://user:secret-redis-pw@redis.internal:6379/0?ssl_cert_reqs=none",
        "rediss://user:secret-redis-pw@redis.internal:6379/0?ssl_cert_reqs=optional",
        "rediss://user:secret-redis-pw@redis.internal:6379/0?ssl_check_hostname=false",
        "rediss://user:secret-redis-pw@redis.internal:6379/0?ssl_check_hostname=0",
    ],
)
def test_unsafe_production_redis_urls_rejected_without_leaking_credentials(
    unsafe_prod_redis_url: str,
) -> None:
    with pytest.raises(ValidationError, match="REDIS_URL") as exc_info:
        Settings(
            _env_file=None,
            ENV="production",
            DATABASE_URL=_VALID_PROD_DB,
            JWT_SECRET_KEY=_STRONG_PROD_SECRET,
            CORS_ORIGINS=_VALID_PROD_CORS,
            ALLOWED_HOSTS=_VALID_PROD_HOSTS,
            RATE_LIMIT_ENABLED=True,
            REDIS_URL=unsafe_prod_redis_url,
            RATE_LIMIT_HMAC_SECRET=_STRONG_PROD_HMAC_SECRET,
        )
    assert "secret-redis-pw" not in str(exc_info.value)


def test_production_redis_url_allows_strict_tls_query_params() -> None:
    strict_url = (
        "rediss://user:prod-redis-pw@redis.internal:6379/0"
        "?ssl_cert_reqs=required&ssl_check_hostname=true"
    )
    settings = Settings(
        _env_file=None,
        ENV="production",
        DATABASE_URL=_VALID_PROD_DB,
        JWT_SECRET_KEY=_STRONG_PROD_SECRET,
        CORS_ORIGINS=_VALID_PROD_CORS,
        ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        RATE_LIMIT_ENABLED=True,
        REDIS_URL=strict_url,
        RATE_LIMIT_HMAC_SECRET=_STRONG_PROD_HMAC_SECRET,
    )
    assert settings.REDIS_URL is not None
    assert settings.REDIS_URL.get_secret_value() == strict_url


@pytest.mark.parametrize(
    ("field_name", "bad_value"),
    [
        ("LOGIN_IP_LIMIT", 0),
        ("LOGIN_IP_LIMIT", -1),
        ("LOGIN_IP_LIMIT", 10_001),
        ("LOGIN_IP_LIMIT", 15.5),
        ("LOGIN_IP_LIMIT", 15.0),
        ("LOGIN_IP_LIMIT", "15.0"),
        ("LOGIN_IP_LIMIT", True),
        ("LOGIN_IP_WINDOW_SECONDS", 0),
        ("LOGIN_IP_WINDOW_SECONDS", -60),
        ("LOGIN_IP_WINDOW_SECONDS", 86_401),
        ("LOGIN_ACCOUNT_IP_FAILURE_LIMIT", 0),
        ("LOGIN_ACCOUNT_IP_FAILURE_LIMIT", -5),
        ("LOGIN_ACCOUNT_IP_WINDOW_SECONDS", 0),
        ("LOGIN_ACCOUNT_IP_WINDOW_SECONDS", -1),
        ("REGISTER_IP_LIMIT", 0),
        ("REGISTER_IP_LIMIT", -2),
        ("REGISTER_IP_WINDOW_SECONDS", 0),
        ("REGISTER_IP_WINDOW_SECONDS", -10),
        ("LOGIN_RESERVATION_LEASE_SECONDS", 0),
        ("LOGIN_RESERVATION_LEASE_SECONDS", -30),
        ("LOGIN_RESERVATION_LEASE_SECONDS", 601),
        ("LOGIN_RESERVATION_LEASE_SECONDS", 120.5),
        ("REDIS_CONNECT_TIMEOUT_SECONDS", 0),
        ("REDIS_CONNECT_TIMEOUT_SECONDS", -1.0),
        ("REDIS_CONNECT_TIMEOUT_SECONDS", 31.0),
        ("REDIS_CONNECT_TIMEOUT_SECONDS", float("nan")),
        ("REDIS_CONNECT_TIMEOUT_SECONDS", float("inf")),
        ("REDIS_CONNECT_TIMEOUT_SECONDS", True),
        ("REDIS_SOCKET_TIMEOUT_SECONDS", 0),
        ("REDIS_SOCKET_TIMEOUT_SECONDS", -0.5),
        ("REDIS_SOCKET_TIMEOUT_SECONDS", 60.0),
        ("REDIS_SOCKET_TIMEOUT_SECONDS", float("-inf")),
    ],
)
def test_rate_limit_numeric_validation_rejects_invalid_bounds_and_types(
    field_name: str,
    bad_value,
) -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, ENV="development", **{field_name: bad_value})


def test_rate_limit_numeric_settings_accept_valid_env_strings(monkeypatch) -> None:
    monkeypatch.setenv("LOGIN_IP_LIMIT", "25")
    monkeypatch.setenv("LOGIN_IP_WINDOW_SECONDS", "120")
    monkeypatch.setenv("REDIS_CONNECT_TIMEOUT_SECONDS", "2.5")
    monkeypatch.setenv("REDIS_SOCKET_TIMEOUT_SECONDS", "3.0")
    monkeypatch.setenv("LOGIN_RESERVATION_LEASE_SECONDS", "90")

    settings = Settings(_env_file=None, ENV="testing")
    assert settings.LOGIN_IP_LIMIT == 25
    assert settings.LOGIN_IP_WINDOW_SECONDS == 120
    assert settings.REDIS_CONNECT_TIMEOUT_SECONDS == 2.5
    assert settings.REDIS_SOCKET_TIMEOUT_SECONDS == 3.0
    assert settings.LOGIN_RESERVATION_LEASE_SECONDS == 90


def test_redis_url_and_hmac_secret_masked_in_representations() -> None:
    redis_pw = "synthetic-redis-secret-456"
    hmac_secret = "synthetic-hmac-secret-with-at-least-32-chars"
    redis_url = f"rediss://svc:{redis_pw}@redis.internal:6379/1"

    settings = Settings(
        _env_file=None,
        ENV="production",
        DATABASE_URL=_VALID_PROD_DB,
        JWT_SECRET_KEY=_STRONG_PROD_SECRET,
        CORS_ORIGINS=_VALID_PROD_CORS,
        ALLOWED_HOSTS=_VALID_PROD_HOSTS,
        RATE_LIMIT_ENABLED=True,
        REDIS_URL=f"  {redis_url}  ",
        RATE_LIMIT_HMAC_SECRET=hmac_secret,
    )

    assert isinstance(settings.REDIS_URL, SecretStr)
    assert settings.REDIS_URL.get_secret_value() == redis_url
    assert isinstance(settings.RATE_LIMIT_HMAC_SECRET, SecretStr)
    assert settings.RATE_LIMIT_HMAC_SECRET.get_secret_value() == hmac_secret

    serialized_json = json.dumps(settings.model_dump(mode="json"))
    for rendered in (
        repr(settings),
        str(settings),
        repr(settings.REDIS_URL),
        str(settings.REDIS_URL),
        str(settings.model_dump()),
        serialized_json,
    ):
        assert redis_pw not in rendered
        assert hmac_secret not in rendered

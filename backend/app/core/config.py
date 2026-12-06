from functools import lru_cache
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables or .env."""

    APP_NAME: str = "BizLedger"
    ENV: str = "development"
    DATABASE_URL: str = "postgresql+psycopg://bizledger:bizledger@localhost:5432/bizledger"

    JWT_SECRET_KEY: str = "change-me-in-production-use-a-long-random-secret"
    JWT_ALGORITHM: str = "HS256"
    JWT_SESSION_EXPIRE_MINUTES: int = 720  # 12 hours when Remember Me is unchecked
    JWT_EXPIRE_MINUTES: int = 10080  # 7 days when Remember Me is checked

    COOKIE_SECURE: bool = False
    COOKIE_SAMESITE: str = "lax"
    ACCESS_COOKIE_NAME: str = "access_token"
    CSRF_COOKIE_NAME: str = "csrf_token"
    CSRF_HEADER_NAME: str = "X-CSRF-Token"

    CORS_ORIGINS: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def is_production(self) -> bool:
        return self.ENV.strip().lower() == "production"

    @property
    def effective_cookie_secure(self) -> bool:
        """Always enforce Secure cookies in production."""
        return self.is_production or self.COOKIE_SECURE

    @model_validator(mode="after")
    def validate_security_settings(self) -> "Settings":
        allowed_algorithms = {"HS256", "HS384", "HS512"}
        if self.JWT_ALGORITHM not in allowed_algorithms:
            raise ValueError(f"JWT_ALGORITHM must be one of {sorted(allowed_algorithms)}")

        samesite = self.COOKIE_SAMESITE.strip().lower()
        if samesite not in {"lax", "strict", "none"}:
            raise ValueError("COOKIE_SAMESITE must be 'lax', 'strict', or 'none'")
        self.COOKIE_SAMESITE = samesite

        if samesite == "none" and not self.effective_cookie_secure:
            raise ValueError("COOKIE_SAMESITE='none' requires Secure cookies")

        if self.is_production and (
            self.JWT_SECRET_KEY == "change-me-in-production-use-a-long-random-secret"
            or len(self.JWT_SECRET_KEY) < 32
        ):
            raise ValueError("JWT_SECRET_KEY must be set to a strong >=32-char secret in production")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()

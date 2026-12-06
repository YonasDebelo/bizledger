from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import secrets

import jwt
from jwt import InvalidTokenError
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher

from app.core.config import get_settings

_password_hasher = PasswordHash((Argon2Hasher(),))
# Pre-computed Argon2 hash used to keep login timing uniform when an email is unknown.
_DUMMY_PASSWORD_HASH = _password_hasher.hash("bizledger-dummy-timing-check")


def hash_password(plain_password: str) -> str:
    """Hash a plaintext password using Argon2."""
    return _password_hasher.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    """Verify a plaintext password against a stored Argon2 hash."""
    return _password_hasher.verify(plain_password, password_hash)


def verify_dummy_password(plain_password: str) -> None:
    """Run a constant-cost Argon2 check when a user record does not exist."""
    _password_hasher.verify(plain_password, _DUMMY_PASSWORD_HASH)


def create_access_token(user_id: int, expires_delta: timedelta) -> str:
    """Create a signed JWT carrying the authenticated user's ID."""
    settings = get_settings()
    now = datetime.now(UTC)
    payload = {
        "sub": str(user_id),
        "type": "access",
        "iat": now,
        "exp": now + expires_delta,
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> int:
    """Verify and decode an access JWT, returning the user ID or raising ValueError."""
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM],
            options={"require": ["sub", "exp", "iat", "type"]},
        )
    except InvalidTokenError as exc:
        raise ValueError("Invalid or expired authentication token") from exc

    if payload.get("type") != "access":
        raise ValueError("Invalid authentication token type")

    subject = payload.get("sub")
    try:
        user_id = int(subject)
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid authentication token subject") from exc

    if user_id <= 0:
        raise ValueError("Invalid authentication token subject")
    return user_id


def _sign_csrf_nonce(user_id: int, nonce: str) -> str:
    settings = get_settings()
    message = f"{user_id}:{nonce}".encode("utf-8")
    secret = settings.JWT_SECRET_KEY.encode("utf-8")
    return hmac.new(secret, message, hashlib.sha256).hexdigest()


def generate_csrf_token(user_id: int) -> str:
    """Generate a random CSRF token cryptographically bound to the authenticated user ID."""
    nonce = secrets.token_urlsafe(24)
    signature = _sign_csrf_nonce(user_id, nonce)
    return f"{nonce}.{signature}"


def verify_csrf_token(
    cookie_token: str | None,
    header_token: str | None,
    user_id: int,
) -> bool:
    """Verify double-submit CSRF equality and server-side HMAC binding to user_id."""
    if not cookie_token or not header_token:
        return False
    if not hmac.compare_digest(cookie_token, header_token):
        return False

    parts = cookie_token.split(".", 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return False
    nonce, provided_sig = parts
    expected_sig = _sign_csrf_nonce(user_id, nonce)
    return hmac.compare_digest(provided_sig, expected_sig)

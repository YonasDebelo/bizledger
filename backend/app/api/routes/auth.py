from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_current_user_for_mutation, validate_request_origin
from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import create_access_token, generate_csrf_token
from app.models.user import User
from app.schemas.auth import LoginRequest, RegisterRequest, UserPublic
from app.services.auth_service import (
    EmailAlreadyRegisteredError,
    authenticate_user,
    register_user,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_auth_cookies(response: Response, user_id: int, remember_me: bool) -> None:
    settings = get_settings()
    if remember_me:
        token_ttl = timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
        cookie_max_age: int | None = int(token_ttl.total_seconds())
    else:
        token_ttl = timedelta(minutes=settings.JWT_SESSION_EXPIRE_MINUTES)
        cookie_max_age = None

    access_token = create_access_token(user_id=user_id, expires_delta=token_ttl)
    csrf_token = generate_csrf_token(user_id=user_id)

    response.set_cookie(
        key=settings.ACCESS_COOKIE_NAME,
        value=access_token,
        max_age=cookie_max_age,
        httponly=True,
        secure=settings.effective_cookie_secure,
        samesite=settings.COOKIE_SAMESITE,
        path="/",
    )
    response.set_cookie(
        key=settings.CSRF_COOKIE_NAME,
        value=csrf_token,
        max_age=cookie_max_age,
        httponly=False,
        secure=settings.effective_cookie_secure,
        samesite=settings.COOKIE_SAMESITE,
        path="/",
    )


def _clear_auth_cookies(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(
        key=settings.ACCESS_COOKIE_NAME,
        path="/",
        secure=settings.effective_cookie_secure,
        samesite=settings.COOKIE_SAMESITE,
    )
    response.delete_cookie(
        key=settings.CSRF_COOKIE_NAME,
        path="/",
        secure=settings.effective_cookie_secure,
        samesite=settings.COOKIE_SAMESITE,
    )


@router.post("/register", response_model=UserPublic, status_code=status.HTTP_201_CREATED)
def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> User:
    """Register a new store owner account and establish an authenticated cookie session."""
    validate_request_origin(request)
    try:
        user = register_user(db, payload)
    except EmailAlreadyRegisteredError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc

    _set_auth_cookies(response, user_id=user.id, remember_me=False)
    return user


@router.post("/login", response_model=UserPublic)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> User:
    """Verify credentials and set HttpOnly access JWT and readable CSRF cookies."""
    validate_request_origin(request)
    user = authenticate_user(db, email=payload.email, password=payload.password)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password. Please try again.",
        )

    _set_auth_cookies(response, user_id=user.id, remember_me=payload.remember_me)
    return user


@router.post("/logout")
def logout(
    response: Response,
    _current_user: User = Depends(get_current_user_for_mutation),
) -> dict[str, str]:
    """Clear authentication and CSRF cookies for the current session."""
    _clear_auth_cookies(response)
    return {"detail": "Logged out successfully."}


@router.get("/me", response_model=UserPublic)
def get_me(current_user: User = Depends(get_current_user)) -> User:
    """Return safe public profile fields for the currently authenticated user."""
    return current_user

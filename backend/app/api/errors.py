from fastapi import HTTPException


class CodedHTTPException(HTTPException):
    """HTTPException carrying a stable machine-readable error code for localized clients."""

    def __init__(
        self,
        status_code: int,
        detail: str,
        code: str,
        *,
        headers: dict[str, str] | None = None,
        clear_auth_cookies: bool = False,
    ) -> None:
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code
        self.clear_auth_cookies = clear_auth_cookies

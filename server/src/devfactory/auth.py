"""Who may use the API.

- A developer: "Authorization: Bearer <ID token of their company sign-in>" (devfactory.signin).
- A service (GitHub Actions, the command line): "Authorization: Bearer <DEVFACTORY_API_TOKEN>".
- With neither configured, anyone on this machine. The server refuses to listen beyond it like that.
"""

from __future__ import annotations

import hmac
import logging
from dataclasses import dataclass

from aiohttp import web

from devfactory.config import Settings
from devfactory.signin import CompanySignIn, SignInRejected, SignInUnavailable

log = logging.getLogger("devfactory")

OPEN_PATHS = ("/healthz", "/v1/info", "/api/messages")  # the last one checks Microsoft's own token (devfactory.teams)
OPEN_FOLDER = "/teams/files/"  # each address has a key nobody can guess


@dataclass(frozen=True)
class Caller:
    name: str
    is_service: bool

    @property
    def auth(self) -> str:
        return "service" if self.is_service else "company"


SERVICE = Caller("service", is_service=True)
CALLER: web.RequestKey[Caller] = web.RequestKey("caller", Caller)


def json_error(status: int, message: str, **extra: object) -> web.Response:
    return web.json_response({"error": message, **extra}, status=status)


def sign_in_error(message: str) -> web.Response:
    """401 that tells the IDE to offer the company sign-in."""
    return json_error(401, message, auth="sign_in")


def is_manager(settings: Settings, caller: Caller) -> bool:
    """Who may see everybody's usage and change what others wrote. On a server without sign-in, anyone on that machine."""
    if caller.is_service:
        return auth_kind(settings) == "none"
    return caller.name.lower() in settings.managers


def auth_kind(settings: Settings) -> str:
    """How to identify yourself: "company", "token" or "none"."""
    return "company" if settings.sign_in.enabled else "token" if settings.api_token else "none"


def authentication(settings: Settings, sign_in: CompanySignIn | None):
    """The middleware that puts request[CALLER] in place, or answers 401."""

    @web.middleware
    async def authenticate(request: web.Request, handler):
        if request.path in OPEN_PATHS or request.path.startswith(OPEN_FOLDER):
            return await handler(request)
        token = _bearer(request)
        if settings.api_token and hmac.compare_digest(token.encode(), settings.api_token.encode()):
            request[CALLER] = SERVICE
        elif sign_in is not None:
            if not token:
                return sign_in_error("Sign in with your company account.")
            try:
                request[CALLER] = Caller(await sign_in.email(token), is_service=False)
            except SignInRejected as exc:
                return sign_in_error(str(exc))
            except SignInUnavailable as exc:
                log.warning("cannot check a sign-in: %s", exc)
                return json_error(502, str(exc))
        elif settings.api_token:
            return json_error(401, "Missing or wrong token.")
        else:
            request[CALLER] = SERVICE
        return await handler(request)

    return authenticate


def _bearer(request: web.Request) -> str:
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    return token.strip() if scheme.lower() == "bearer" else ""

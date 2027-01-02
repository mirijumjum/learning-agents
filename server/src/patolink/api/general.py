"""What the server is and who is calling."""

from __future__ import annotations

import json
import logging
from importlib import resources

from aiohttp import web

from patolink.auth import CALLER, auth_kind, is_manager, json_error
from patolink.config import Settings
from patolink.model_link import ModelLink, can_change
from patolink.signin import CompanySignIn, SignInUnavailable
from patolink.usage import UsageLog

log = logging.getLogger("patolink")
API_VERSION = "3"


# What every server does. The extensions no longer look for it, but those already installed hide what is not here: it can go
# when nobody has them.
FOR_OLD_EXTENSIONS = ("ask_stream", "project_guide", "usage", "limits", "summary", "team", "agent_plan", "feedback", "status")


def features(settings: Settings) -> list[str]:
    """What this server can do, for the IDEs."""
    agent = settings.tools and settings.agent
    optional = {
        "model_choice": settings.models.strong != settings.models.fast,
        "tools": settings.tools,
        "agent": agent,
        "agent_summary": agent,  # it always goes with "agent": the same extensions ask for it
        "complete": settings.completions,
        "next_edit": settings.completions,  # the same, with "complete"
        "documents": settings.documents,
        "screenshots": settings.vision,
        "model_settings": can_change(settings),
    }
    return [*FOR_OLD_EXTENSIONS, *(name for name, on in optional.items() if on)]


def latest_extensions(settings: Settings) -> dict:
    """The versions of the extensions that came with this server and what is new in them, for the IDEs to say so."""
    releases = json.loads(resources.files("patolink").joinpath("releases.json").read_text(encoding="utf-8"))
    return {**releases, "url": settings.extensions_url}


class GeneralApi:
    """What the server is and who is calling."""

    def __init__(self, settings: Settings, sign_in: CompanySignIn | None, usage: UsageLog, link: ModelLink) -> None:
        self.settings = settings
        self.link = link
        self.usage = usage
        self.sign_in = sign_in
        self.extensions = latest_extensions(settings)

    def routes(self) -> list[web.RouteDef]:
        return [
            web.get("/healthz", self.health),
            web.get("/v1/info", self.info),
            web.get("/v1/whoami", self.whoami),
        ]

    async def health(self, request: web.Request) -> web.Response:
        return web.json_response({"ok": True, "enabled": self.settings.enabled})

    async def info(self, request: web.Request) -> web.Response:
        model = await self.link.look()  # first: it may change the limits
        body: dict[str, object] = {
            "name": "Patolink",
            "version": API_VERSION,
            "mode": self.settings.mode,
            "auth": auth_kind(self.settings),
            "enabled": self.settings.enabled,
            "model_state": model.state,
            "features": features(self.settings),
            "mcp_allowed": list(self.settings.mcp_allowed),
            "guide_chars": min(self.settings.guide_chars, self.settings.max_context_chars),
            "tool_chars": self.settings.tool_chars,
        }
        if self.sign_in is not None:
            try:
                body["sign_in"] = await self.sign_in.client_info()
            except SignInUnavailable as exc:
                log.warning("cannot describe the sign-in: %s", exc)
                return json_error(502, str(exc))
        return web.json_response(body)

    async def whoami(self, request: web.Request) -> web.Response:
        caller, models = request[CALLER], self.settings.models
        return web.json_response({
            "user": caller.name,
            "manager": is_manager(self.settings, caller),
            "auth": caller.auth,
            "mode": self.settings.mode,
            "models": {"strong": models.strong, "fast": models.fast},
            "allowance": self.usage.allowance(caller.name, is_service=caller.is_service),
            "extensions": self.extensions,
        })

"""What the server is and who is calling."""

from __future__ import annotations

import json
import logging
from importlib import resources

from aiohttp import web

from devfactory import assist
from devfactory.auth import CALLER, auth_kind, is_manager, json_error
from devfactory.config import Settings
from devfactory.jobs import JobQueue
from devfactory.model_link import ModelLink, can_change
from devfactory.signin import CompanySignIn, SignInUnavailable
from devfactory.usage import UsageLog

log = logging.getLogger("devfactory")
API_VERSION = "3"


def features(settings: Settings) -> list[str]:
    """What this server can do, for the IDEs."""
    models = settings.models
    optional = {"model_choice": models.strong != models.fast, "tools": settings.tools, "agent": settings.tools and settings.agent, "agent_summary": settings.tools and settings.agent, "complete": settings.completions, "next_edit": settings.completions, "documents": settings.documents, "screenshots": settings.vision, "model_settings": can_change(settings)}
    return ["ask_stream", "project_guide", "usage", "limits", "summary", "team", "agent_plan", "feedback", "status", *(name for name, on in optional.items() if on)]


def latest_extensions(settings: Settings) -> dict:
    """The versions of the extensions that came with this server and what is new in them, for the IDEs to say so."""
    releases = json.loads(resources.files("devfactory").joinpath("releases.json").read_text(encoding="utf-8"))
    return {**releases, "url": settings.extensions_url}


class GeneralApi:
    """What the server is and who is calling."""

    def __init__(self, settings: Settings, sign_in: CompanySignIn | None, queue: JobQueue, usage: UsageLog, link: ModelLink) -> None:
        self.settings = settings
        self.link = link
        self.usage = usage
        self.sign_in = sign_in
        self.queue = queue
        self.extensions = latest_extensions(settings)

    def routes(self) -> list[web.RouteDef]:
        return [
            web.get("/healthz", self.health),
            web.get("/v1/info", self.info),
            web.get("/v1/whoami", self.whoami),
        ]

    async def health(self, request: web.Request) -> web.Response:
        return web.json_response({"ok": True, "enabled": self.settings.enabled, "queued": len(self.queue)})

    async def info(self, request: web.Request) -> web.Response:
        model = await self.link.look()  # first: it may change the limits
        body: dict[str, object] = {
            "name": "DevFactory",
            "version": API_VERSION,
            "mode": self.settings.mode,
            "auth": auth_kind(self.settings),
            "enabled": self.settings.enabled,
            "model_state": model.state,
            "kinds": list(assist.KINDS),
            "features": features(self.settings),
            "mcp_allowed": list(self.settings.mcp_allowed),
            "guide_chars": min(self.settings.guide_chars, self.settings.max_context_chars),
            "tool_chars": self.settings.tool_chars,
            "languages": list(self.settings.translate_to),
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

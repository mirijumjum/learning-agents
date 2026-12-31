"""The rules and commands the team shares."""

from __future__ import annotations

import dataclasses
import logging

from aiohttp import web

from devfactory.api.common import read_json
from devfactory.auth import CALLER, is_manager, json_error
from devfactory.config import Settings
from devfactory.files import AssistError
from devfactory.team import NotYours, TeamLibrary

log = logging.getLogger("devfactory")


class TeamApi:
    """The rules and commands the team shares."""

    def __init__(self, settings: Settings, team: TeamLibrary) -> None:
        self.settings = settings
        self.team = team

    def routes(self) -> list[web.RouteDef]:
        one = "/v1/team/{kind}/{name}"
        return [web.get("/v1/team", self.list), web.put(one, self.save), web.delete(one, self.delete)]

    async def list(self, request: web.Request) -> web.Response:
        caller = request[CALLER]
        manager = is_manager(self.settings, caller)
        return web.json_response({"items": [
            {**dataclasses.asdict(item), "editable": manager or item.author == caller.name} for item in self.team.all()
        ]})

    async def save(self, request: web.Request) -> web.Response:
        body = await read_json(request)
        return self._change(request, lambda kind, name, user, manager: self.team.save(kind, name, body, user, manager=manager))

    async def delete(self, request: web.Request) -> web.Response:
        return self._change(request, lambda kind, name, user, manager: self.team.delete(kind, name, user, manager=manager))

    def _change(self, request: web.Request, action) -> web.Response:
        caller, kind, name = request[CALLER], request.match_info["kind"], request.match_info["name"]
        try:
            done = action(kind, name, caller.name, is_manager(self.settings, caller))
        except AssistError as exc:
            return json_error(400, str(exc))
        except NotYours as exc:
            return json_error(403, str(exc))
        if not done:
            return json_error(404, "It is no longer there.")
        log.info("team %s %s: %s by %s", kind, name, "deleted" if request.method == "DELETE" else "saved", caller.name)
        return web.json_response({"ok": True})

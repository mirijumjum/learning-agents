"""What each person has used."""

from __future__ import annotations

import logging

from aiohttp import web

from devfactory.api.common import read_json
from devfactory.auth import CALLER, is_manager, json_error
from devfactory.config import Settings
from devfactory.files import AssistError
from devfactory.usage import EVERYBODY, UsageLog, as_csv, parse_limit, parse_range, parse_rating, parse_week

log = logging.getLogger("devfactory")


class UsageApi:
    """What each person has used. Only managers see the others, and limit it."""

    def __init__(self, settings: Settings, usage: UsageLog) -> None:
        self.settings = settings
        self.usage = usage

    def routes(self) -> list[web.RouteDef]:
        return [
            web.get("/v1/usage", self.mine),
            web.get("/v1/usage/team", self.everybody),
            web.get("/v1/usage/summary", self.summary),
            web.put("/v1/usage/limits", self.set_limit),
            web.post("/v1/feedback", self.rate),
        ]

    async def rate(self, request: web.Request) -> web.Response:
        try:
            self.usage.rate(*parse_rating(await read_json(request)))
        except AssistError as exc:
            return json_error(400, str(exc))
        return web.json_response({"ok": True})

    async def mine(self, request: web.Request) -> web.Response:
        return self._report(request, request[CALLER].name)

    async def set_limit(self, request: web.Request) -> web.Response:
        if not is_manager(self.settings, request[CALLER]):
            return json_error(403, "Only the managers of this server can limit what the team uses.")
        try:
            user, tokens = parse_limit(await read_json(request))
        except AssistError as exc:
            return json_error(400, str(exc))
        self.usage.set_limit(user, tokens)
        log.info("limit of %s: %s tokens a month, by %s", user, tokens, request[CALLER].name)
        return web.json_response({"ok": True})

    async def everybody(self, request: web.Request) -> web.Response:
        if not is_manager(self.settings, request[CALLER]):
            return json_error(403, "Only the managers of this server can see what the team uses.")
        return self._report(request, None)

    async def summary(self, request: web.Request) -> web.Response:
        if not is_manager(self.settings, request[CALLER]):
            return json_error(403, "Only the managers of this server can see what the team uses.")
        try:
            return web.json_response(self.usage.summary(parse_week(request.query)))
        except AssistError as exc:
            return json_error(400, str(exc))

    def _report(self, request: web.Request, user: str | None) -> web.Response:
        try:
            days = parse_range(request.query)
        except AssistError as exc:
            return json_error(400, str(exc))
        report = self.usage.report(*days, user)
        if user is None and request.query.get("format") == "csv":
            return web.Response(text=as_csv(report), content_type="text/csv", charset="utf-8")
        if user is None:
            report["ratings"] = self.usage.ratings(*days)
            limits = self.usage.limits()
            report["limit"] = limits.pop(EVERYBODY, None)
            report["limits"] = [{"user": name, "tokens": tokens, "used": self.usage.month(name)} for name, tokens in limits.items()]
        else:
            report["allowance"] = self.usage.allowance(user, is_service=request[CALLER].is_service)
        return web.json_response(report)

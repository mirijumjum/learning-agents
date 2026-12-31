"""What every part of the API uses."""

from __future__ import annotations

import json

from aiohttp import web

from devfactory.auth import CALLER, Caller, json_error
from devfactory.config import Settings
from devfactory.usage import UsageLog

LINES = "application/x-ndjson"
SWITCHED_OFF = "The agents are switched off."
NO_TOKENS_LEFT = "You have used your tokens of this month. They start again on the first; the managers of the server can give you more."


async def read_json(request: web.Request) -> dict:
    try:
        body = await request.json()
    except (ValueError, UnicodeDecodeError):
        body = None
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text='{"error": "Send a JSON object."}', content_type="application/json")
    return body


def cannot_use(settings: Settings, usage: UsageLog, caller: Caller) -> tuple[int, str] | None:
    """Why somebody cannot use the models now: they are switched off, or this month's tokens are used up."""
    if not settings.enabled:
        return 503, SWITCHED_OFF
    if usage.left(caller.name, is_service=caller.is_service) == 0:
        return 429, NO_TOKENS_LEFT
    return None


def refusal(settings: Settings, usage: UsageLog, request: web.Request) -> web.Response | None:
    why = cannot_use(settings, usage, request[CALLER])
    return json_error(*why) if why else None


class LineResponse:
    """An answer in several parts, one JSON object per line. It starts with the first one."""

    def __init__(self, request: web.Request) -> None:
        self._request = request
        self._response = web.StreamResponse(headers={"Content-Type": LINES, "Cache-Control": "no-cache"})

    @property
    def started(self) -> bool:
        return self._response.prepared

    async def start(self) -> None:
        await self._response.prepare(self._request)

    async def send(self, item: dict) -> None:
        if not self.started:
            await self.start()
        await self._response.write((json.dumps(item, ensure_ascii=False) + "\n").encode("utf-8"))

    async def end(self) -> web.StreamResponse:
        await self._response.write_eof()
        return self._response

"""The assistant of the IDEs."""

from __future__ import annotations

import asyncio
import dataclasses
import logging
import time
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from functools import partial
from typing import TypeVar

from aiohttp import web

from devfactory import assist, completion, documents, next_edit, project_guide
from devfactory.agents import ClientFactory, Meter
from devfactory.api.common import LINES, LineResponse, cannot_use, read_json, refusal
from devfactory.auth import CALLER, Caller, json_error
from devfactory.config import Settings
from devfactory.errors import describe_failure
from devfactory.fill import create_fill_model
from devfactory.metrics import Metrics
from devfactory.team import TeamLibrary
from devfactory.teams.answering import Refused
from devfactory.turns import Turns
from devfactory.usage import ACTIVITIES, UsageLog

log = logging.getLogger("devfactory")
Result = TypeVar("Result")


class AssistApi:
    """The assistant of the IDEs: answered within the same call."""

    def __init__(self, settings: Settings, client_factory: ClientFactory, usage: UsageLog, team: TeamLibrary, metrics: Metrics) -> None:
        self.settings = settings
        self.usage = usage
        self.team = team
        self.client_factory = client_factory
        self.fill = create_fill_model(settings)
        self.metrics = metrics
        self.turns = Turns(settings.assist_concurrency, settings.assist_per_person)
        self.quick_turns = Turns(settings.assist_concurrency, settings.assist_per_person)  # completions cannot wait for a long answer

    def use(self, settings: Settings, client_factory: ClientFactory) -> None:
        """Another model, or other limits, for the requests that come from now on."""
        if client_factory is not self.client_factory:
            self.fill = create_fill_model(settings)
        self.settings, self.client_factory = settings, client_factory

    def routes(self) -> list[web.RouteDef]:
        return [
            web.post("/v1/assist/ask", self.ask),
            web.post("/v1/assist/ask/stream", self.ask_stream),
            web.post("/v1/assist/agent/stream", self.agent_stream),
            web.post("/v1/assist/agent/summary", self.agent_summary),
            web.post("/v1/assist/propose", self.propose),
            web.post("/v1/assist/review", self.review),
            web.post("/v1/assist/guide", self.guide),
            web.post("/v1/assist/complete", self.complete),
            web.post("/v1/assist/next-edit", self.next_edit),
            web.post("/v1/documents", self.document),
        ]

    async def run(self, caller: Caller, kind: str, action: Callable[[Settings, ClientFactory, Meter], Awaitable[Result]]) -> Result:
        """Work that does not come from the API (devfactory.teams), with the same turns, limits and counts."""
        if why := cannot_use(self.settings, self.usage, caller):
            raise Refused(why[1])
        meter = Meter(self.settings.max_tokens_per_job)
        async with self._turn(caller.name, kind, self.turns, None) as ended:
            try:
                return await action(self.settings, self.client_factory, meter)
            except Exception:
                ended("error")
                raise
            finally:
                if meter.used:
                    self.usage.add(caller.name, kind, meter.used, 1)

    async def ask(self, request: web.Request) -> web.Response:
        async def answer(settings: Settings, factory: ClientFactory, body: dict, meter: Meter) -> dict:
            text, tokens = await assist.ask(settings, factory, body, meter)
            return {"answer": text, "tokens": tokens}

        return await self._answer(request, "ask", answer)

    async def propose(self, request: web.Request) -> web.Response:
        return await self._answer(request, "propose", self._as_dict(assist.propose), written=True)

    async def review(self, request: web.Request) -> web.Response:
        return await self._answer(request, "review", self._as_dict(assist.review))

    async def guide(self, request: web.Request) -> web.Response:
        return await self._answer(request, "guide", self._as_dict(project_guide.write_part))

    async def complete(self, request: web.Request) -> web.Response:
        if not self.settings.completions:
            return json_error(403, "Completing code while typing is switched off on this server.")
        return await self._answer(request, "complete", self._as_dict(partial(completion.complete, fill=self.fill)), self.quick_turns)

    async def next_edit(self, request: web.Request) -> web.Response:
        if not self.settings.completions:
            return json_error(403, "Completing code while typing is switched off on this server.")
        return await self._answer(request, "complete", self._as_dict(next_edit.suggest), self.quick_turns)

    async def document(self, request: web.Request) -> web.Response:
        if not self.settings.documents:
            return json_error(403, "Making documents is switched off on this server.")
        # "office": "document" is already the kind of a proposal that documents code.
        return await self._answer(request, "office", self._as_dict(documents.make))

    async def agent_stream(self, request: web.Request) -> web.StreamResponse:
        """One turn of the agent mode. As ask_stream, with the tools that act (devfactory.tools)."""
        if not self.settings.agent:
            return json_error(403, "The agent mode is switched off on this server.")
        return await self.ask_stream(request, agent=True)

    async def agent_summary(self, request: web.Request) -> web.Response:
        if not self.settings.agent:
            return json_error(403, "The agent mode is switched off on this server.")
        return await self._answer(request, "agent", self._as_dict(assist.summarize))

    async def ask_stream(self, request: web.Request, agent: bool = False) -> web.StreamResponse:
        """Like ask, answered as it is written: one JSON object per line (application/x-ndjson).

        {"delta": "text"} ... then {"done": true, "tokens": n}, or {"calls": [...], "tokens": n} if the model needs to
        look at something in the project first (devfactory.tools), or {"error": "...", "status": n} if it fails
        once started. Errors found before anything is sent are ordinary JSON responses.
        """
        if refused := refusal(self.settings, self.usage, request):
            return refused
        body = self._with_rules(await read_json(request))
        kind = "agent" if agent else "ask"
        try:
            stream = assist.AskStream(self.settings, self.client_factory, body, agent=agent)
        except Exception as exc:
            return json_error(*self._failure(exc, "ask"))
        lines = LineResponse(request)
        send = lines.send
        await lines.start()

        async with self._turn(request[CALLER].name, kind, self.turns, lambda waiting: send({"waiting": waiting})) as ended:
            try:
                async for piece in stream.pieces():
                    await send({"delta": piece})
                end = {"calls": [dataclasses.asdict(call) for call in stream.calls]} if stream.calls else {"done": True}
                await send({**end, "tokens": stream.meter.used})
                log.info("assist %s (stream) by %s: %d tokens", kind, request[CALLER].name, stream.meter.used)
            except (ConnectionResetError, asyncio.CancelledError):
                raise  # the IDE went away
            except Exception as exc:
                ended("error")
                status, message = self._failure(exc, "ask")
                await send({"error": message, "status": status})
            finally:
                self._count(request, kind, body, stream.meter)
        return await lines.end()

    @asynccontextmanager
    async def _turn(self, person: str, kind: str, turns: Turns, tell: Callable[[bool], Awaitable[None]] | None):
        """Waits for a turn and measures. It gives the function that says how it ended, if not well.

        `tell` is called with True if it must wait, and then with False when its turn comes.
        """
        asked, outcome, waited = time.monotonic(), "cancelled", False

        async def must_wait() -> None:
            nonlocal waited
            waited = True
            await tell(True)

        def ended(how: str) -> None:
            nonlocal outcome
            outcome = how

        try:
            async with turns.turn(person, must_wait if tell else None):
                if waited:
                    await tell(False)
                self.metrics.time("devfactory_wait_seconds", time.monotonic() - asked, kind=kind)
                yield ended
            outcome = "ok" if outcome == "cancelled" else outcome
        finally:
            self.metrics.count("devfactory_requests_total", kind=kind, outcome=outcome)
            if outcome == "ok":
                self.metrics.time("devfactory_request_seconds", time.monotonic() - asked, kind=kind)

    async def _answer(self, request: web.Request, name: str, action, turns: Turns | None = None, *, written: bool = False) -> web.StreamResponse:
        """`written`: the action can also give its text as it is written, to who asks for it."""
        if refused := refusal(self.settings, self.usage, request):
            return refused
        body, meter = self._with_rules(await read_json(request)), Meter(self.settings.max_tokens_per_job)
        kind = body.get("kind") if name == "propose" else name
        kind = kind if kind in (*assist.KINDS, name) else "edit"
        lines = LineResponse(request)
        failure: tuple[int, str] | None = None
        tell = (lambda waiting: lines.send({"waiting": waiting})) if LINES in request.headers.get("Accept", "") else None
        if written and tell and body.get("stream") is True:
            action = partial(action, tell=lambda text: lines.send({"again": True} if text is None else {"delta": text}))
        async with self._turn(request[CALLER].name, kind, turns or self.turns, tell) as ended:
            try:
                result = await action(self.settings, self.client_factory, body, meter)
            except ConnectionResetError:
                raise  # the IDE went away
            except Exception as exc:
                ended("error")
                failure = self._failure(exc, name)
            finally:
                self._count(request, kind, body, meter)
        if failure is None:
            log.log(logging.DEBUG if name == "complete" else logging.INFO, "assist %s by %s: %d files, %d tokens", name, request[CALLER].name, len(body.get("files") or []), meter.used)
        if not lines.started:
            return json_error(*failure) if failure else web.json_response(result)
        await lines.send({"error": failure[1], "status": failure[0]} if failure else {"result": result})
        return await lines.end()

    @staticmethod
    def _as_dict(action):
        """Adapts an action that returns a dataclass with its tokens."""

        async def run(settings: Settings, factory: ClientFactory, body: dict, meter: Meter, **more) -> dict:
            return dataclasses.asdict(await action(settings, factory, body, meter, **more))

        return run

    def _with_rules(self, body: dict) -> dict:
        """The request with the team's rules for its project, unless it goes without them."""
        project = body.get("project")
        rules = self.team.rules_for(project if isinstance(project, str) else "") if body.get("team_rules") is not False else ""
        return {**body, assist.RULES: rules}

    def _count(self, request: web.Request, kind: str, body: dict, meter: Meter) -> None:
        if not meter.used:
            return
        activity = body.get("activity")
        kind, message = ACTIVITIES.get(activity, (kind, True)) if isinstance(activity, str) else (kind, True)
        message = message and kind != "complete" and not body.get("steps")
        self.usage.add(request[CALLER].name, kind, meter.used, int(message))

    @staticmethod
    def _failure(exc: Exception, name: str) -> tuple[int, str]:
        status, message = describe_failure(exc)
        if status >= 500:
            log.error("assist %s failed", name, exc_info=exc)
        return status, message

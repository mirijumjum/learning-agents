"""HTTP API used by VS Code, Visual Studio, GitHub Actions and the command line.

    GET  /healthz                     no authentication
    GET  /v1/info                     no authentication: how to sign in, which actions exist
    GET  /v1/model                    the local model in use: only on a server of this computer alone
    POST /v1/model/find               the models of a model server
    PUT  /v1/model                    uses another
    GET  /v1/whoami                   who the server thinks you are
    POST /v1/assist/ask               answer a question about some files           (immediate)
    POST /v1/assist/ask/stream        the same, sent as it is written (NDJSON)     (immediate)
    POST /v1/assist/propose           propose changes to some files                (immediate)
    POST /v1/assist/review            review a diff                                (immediate)
    POST /v1/assist/agent/stream      one turn of the agent mode (NDJSON)          (immediate)
    POST /v1/assist/agent/summary     its first steps, when they no longer fit     (immediate)
    POST /v1/assist/guide             write one part of the project guide          (immediate)
    POST /v1/assist/complete          complete the code at the cursor              (immediate)
    POST /v1/assist/next-edit         what else to change after some edits         (immediate)
    POST /v1/jobs                     {"prompt": "...", "languages": ["en", "fr"]}  (queued)
    GET  /v1/jobs                     your latest jobs
    GET  /v1/jobs/{id}                status, progress and result
    POST /v1/jobs/{id}/cancel         stop a queued or running job
    GET  /v1/jobs/{id}/artifacts.zip  task.txt, report.txt and the project
    GET  /v1/usage                    the tokens you have used
    GET  /v1/usage/team               those of everybody: only managers
    GET  /v1/usage/summary            a week next to the one before, and who is near their limit: only managers
    POST /v1/feedback                 whether an answer was good: counted by kind of work, not by person
    PUT  /v1/usage/limits             the tokens a month of a person, or of everybody: only managers
    GET  /v1/team                     the rules and commands the team shares
    PUT  /v1/team/{kind}/{name}       adds or changes one
    DELETE /v1/team/{kind}/{name}
    GET  /v1/metrics                  how long it takes, what fails and who waits, for Prometheus: managers and the server token
    GET  /v1/status                   the same for people, with the last 24 hours: managers and the server token

Who may call it: devfactory.auth. Which models answer: devfactory.backends.
Jobs run one at a time; assistant requests run alongside them, a few at a time (devfactory.turns).

An immediate request that has to wait for its turn, from a client that accepts application/x-ndjson, is told so: the
answer is then {"waiting": true}, {"waiting": false} when its turn comes and, later, {"result": {...}} or {"error": "...", "status": n}, one per line.
With "stream": true, a proposal is also sent as the model writes it: {"delta": "text"}, or {"again": true} if it starts again.
"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import json
import logging
import time
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from functools import partial
from importlib import resources

from aiohttp import web

from devfactory import assist, completion, next_edit, project_guide
from devfactory.agents import ClientFactory, Meter
from devfactory.auth import CALLER, auth_kind, authentication, is_manager, json_error
from devfactory.config import ConfigError, Settings, parse_languages
from devfactory.errors import describe_failure
from devfactory.files import AssistError
from devfactory.fill import create_fill_model
from devfactory.jobs import FINISHED, JobQueue, JobStore, zip_job
from devfactory.metrics import CONTENT_TYPE, Metrics
from devfactory.model_link import ModelApi, ModelLink, can_change
from devfactory.signin import CompanySignIn, SignInUnavailable
from devfactory.team import NotYours, TeamLibrary
from devfactory.turns import Turns
from devfactory.usage import ACTIVITIES, EVERYBODY, UsageLog, as_csv, parse_limit, parse_range, parse_rating, parse_week

log = logging.getLogger("devfactory")

API_VERSION = "3"
MAX_PROMPT_CHARS = 20_000
MAX_LISTED = 50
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


def features(settings: Settings) -> list[str]:
    """What this server can do, for the IDEs."""
    models = settings.models
    optional = {"model_choice": models.strong != models.fast, "tools": settings.tools, "agent": settings.tools and settings.agent, "agent_summary": settings.tools and settings.agent, "complete": settings.completions, "next_edit": settings.completions, "model_settings": can_change(settings)}
    return ["ask_stream", "project_guide", "usage", "limits", "summary", "team", "agent_plan", "feedback", "status", *(name for name, on in optional.items() if on)]


def latest_extensions(settings: Settings) -> dict:
    """The versions of the extensions that came with this server and what is new in them, for the IDEs to say so."""
    releases = json.loads(resources.files("devfactory").joinpath("releases.json").read_text(encoding="utf-8"))
    return {**releases, "url": settings.extensions_url}


def refusal(settings: Settings, usage: UsageLog, request: web.Request) -> web.Response | None:
    """The answer to who cannot use the models now: they are switched off, or this month's tokens are used up."""
    caller = request[CALLER]
    if not settings.enabled:
        return json_error(503, SWITCHED_OFF)
    if usage.left(caller.name, is_service=caller.is_service) == 0:
        return json_error(429, NO_TOKENS_LEFT)
    return None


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
        ]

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

        async with self._turn(request, kind, self.turns, lambda waiting: send({"waiting": waiting})) as ended:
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
    async def _turn(self, request: web.Request, kind: str, turns: Turns, tell: Callable[[bool], Awaitable[None]] | None):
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
            async with turns.turn(request[CALLER].name, must_wait if tell else None):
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
        async with self._turn(request, kind, turns or self.turns, tell) as ended:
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


class JobsApi:
    """Full tasks. Developers only see their own; a service caller sees them all."""

    def __init__(self, settings: Settings, store: JobStore, queue: JobQueue, usage: UsageLog) -> None:
        self.settings = settings
        self.usage = usage
        self.store = store
        self.queue = queue

    def routes(self) -> list[web.RouteDef]:
        return [
            web.post("/v1/jobs", self.create),
            web.get("/v1/jobs", self.list),
            web.get("/v1/jobs/{job_id}", self.show),
            web.post("/v1/jobs/{job_id}/cancel", self.cancel),
            web.get("/v1/jobs/{job_id}/artifacts.zip", self.artifacts),
        ]

    async def create(self, request: web.Request) -> web.Response:
        if refused := refusal(self.settings, self.usage, request):
            return refused
        if self.queue.is_full:
            return json_error(429, "The queue is full, try later.")
        body = await read_json(request)
        prompt, languages = body.get("prompt"), body.get("languages", list(self.settings.translate_to))
        if not isinstance(prompt, str) or not isinstance(languages, (list, str)):
            return json_error(400, 'Send JSON like {"prompt": "...", "languages": ["en"]}')
        if not 0 < len(prompt.strip()) <= MAX_PROMPT_CHARS:
            return json_error(400, f"The prompt must have 1 to {MAX_PROMPT_CHARS} characters.")
        try:
            codes = parse_languages(languages)
        except ConfigError as exc:
            return json_error(400, str(exc))
        job = self.queue.add(prompt.strip(), codes, request[CALLER].name)
        return web.json_response({"id": job["id"], "status": job["status"]}, status=202)

    async def list(self, request: web.Request) -> web.Response:
        jobs = [job for job in self.store.all() if self._visible(request, job)][-MAX_LISTED:]
        return web.json_response({"jobs": jobs[::-1]})

    async def show(self, request: web.Request) -> web.Response:
        return web.json_response(self._find(request))

    async def cancel(self, request: web.Request) -> web.Response:
        job = self._find(request)
        if not self.queue.cancel(job):
            return json_error(409, f"The job is already {job['status']}.")
        return web.json_response({"id": job["id"], "status": "cancelling"}, status=202)

    async def artifacts(self, request: web.Request) -> web.Response:
        job = self._find(request)
        if job["status"] not in FINISHED:
            return json_error(409, "The job has not finished.")
        data = await asyncio.to_thread(zip_job, self.store.path(job["id"]))
        headers = {"Content-Disposition": f'attachment; filename="devfactory-{job["id"][:8]}.zip"'}
        return web.Response(body=data, content_type="application/zip", headers=headers)

    @staticmethod
    def _visible(request: web.Request, job: dict) -> bool:
        caller = request[CALLER]
        return caller.is_service or job.get("user") == caller.name

    def _find(self, request: web.Request) -> dict:
        job = self.store.load(request.match_info["job_id"])
        if job is None or not self._visible(request, job):
            raise web.HTTPNotFound(text='{"error": "No such job."}', content_type="application/json")
        return job


class MetricsApi:
    def __init__(self, settings: Settings, metrics: Metrics, assistant: AssistApi, queue: JobQueue) -> None:
        self.settings = settings
        self.metrics = metrics
        self.assistant = assistant
        self.queue = queue

    def routes(self) -> list[web.RouteDef]:
        return [web.get("/v1/metrics", self.show), web.get("/v1/status", self.status)]

    def _refusal(self, request: web.Request) -> web.Response | None:
        caller = request[CALLER]
        if caller.is_service or is_manager(self.settings, caller):
            return None
        return json_error(403, "Only the managers of this server can see how it is doing.")

    async def status(self, request: web.Request) -> web.Response:
        turns = self.assistant.turns
        return self._refusal(request) or web.json_response({"running": turns.running, "waiting": turns.waiting, "jobs": len(self.queue), **self.metrics.summary()})

    async def show(self, request: web.Request) -> web.Response:
        if refused := self._refusal(request):
            return refused
        turns = self.assistant.turns
        now = {"devfactory_running": turns.running, "devfactory_waiting": turns.waiting, "devfactory_jobs_queued": len(self.queue)}
        return web.Response(body=self.metrics.text(now).encode("utf-8"), headers={"Content-Type": CONTENT_TYPE})


def create_app(settings: Settings) -> web.Application:
    settings.check_server()
    metrics = Metrics()
    link = ModelLink(settings, metrics)
    settings, client_factory = link.settings, link.client_factory
    sign_in = CompanySignIn(settings.sign_in) if settings.sign_in.enabled else None
    store = JobStore(settings.data_dir)
    usage, team = UsageLog(settings.data_dir), TeamLibrary(settings.data_dir)
    queue = JobQueue(settings, client_factory, store, usage)

    async def job_worker(app: web.Application):
        queue.recover()
        workers = [asyncio.create_task(queue.work()), asyncio.create_task(queue.clean())]
        yield
        for worker in workers:
            worker.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await worker
        usage.close()

    app = web.Application(middlewares=[authentication(settings, sign_in)], client_max_size=settings.max_request_bytes)
    general = GeneralApi(settings, sign_in, queue, usage, link)
    app.add_routes(general.routes())
    assistant = AssistApi(settings, client_factory, usage, team, metrics)
    app.add_routes(assistant.routes())
    app.add_routes(ModelApi(link).routes())

    def use(settings: Settings, client_factory: ClientFactory) -> None:
        general.settings = settings
        assistant.use(settings, client_factory)
        queue.use(settings, client_factory)

    link.on_change = use
    app.add_routes(MetricsApi(settings, metrics, assistant, queue).routes())
    app.add_routes(UsageApi(settings, usage).routes())
    app.add_routes(TeamApi(settings, team).routes())
    app.add_routes(JobsApi(settings, store, queue, usage).routes())
    app.cleanup_ctx.append(job_worker)
    return app


def serve(settings: Settings) -> None:
    app = create_app(settings)
    log.info("mode %s, sign-in: %s", settings.mode, auth_kind(settings))
    # When the IDE cancels, the model stops and its turn is for somebody else.
    web.run_app(app, host=settings.host, port=settings.port, handler_cancellation=True)

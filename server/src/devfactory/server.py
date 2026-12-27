"""HTTP API used by VS Code, Visual Studio, GitHub Actions and the command line.

    GET  /healthz                     no authentication
    GET  /v1/info                     no authentication: how to sign in, which actions exist
    GET  /v1/whoami                   who the server thinks you are
    POST /v1/assist/ask               answer a question about some files           (immediate)
    POST /v1/assist/ask/stream        the same, sent as it is written (NDJSON)     (immediate)
    POST /v1/assist/propose           propose changes to some files                (immediate)
    POST /v1/assist/review            review a diff                                (immediate)
    POST /v1/assist/guide             write one part of the project guide          (immediate)
    POST /v1/jobs                     {"prompt": "...", "languages": ["en", "fr"]}  (queued)
    GET  /v1/jobs                     your latest jobs
    GET  /v1/jobs/{id}                status, progress and result
    POST /v1/jobs/{id}/cancel         stop a queued or running job
    GET  /v1/jobs/{id}/artifacts.zip  task.txt, report.txt and the project

Who may call it: devfactory.auth. Which models answer: devfactory.backends.
Jobs run one at a time; assistant requests run alongside them, a few at a time.
"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import json
import logging

from aiohttp import web

from devfactory import assist, project_guide
from devfactory.agents import ClientFactory
from devfactory.auth import CALLER, auth_kind, authentication, json_error
from devfactory.backends import create_client_factory
from devfactory.config import ConfigError, Settings, parse_languages
from devfactory.errors import describe_failure
from devfactory.jobs import FINISHED, JobQueue, JobStore, zip_job
from devfactory.signin import CompanySignIn, SignInUnavailable

log = logging.getLogger("devfactory")

API_VERSION = "3"
MAX_PROMPT_CHARS = 20_000
MAX_LISTED = 50
LISTED_FIELDS = ("id", "status", "created", "started", "finished", "user", "languages", "error")
SWITCHED_OFF = "The agents are switched off."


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
    optional = {"tools": settings.tools, "agent": settings.tools and settings.agent}
    return ["ask_stream", "project_guide", *(name for name, on in optional.items() if on)]


class GeneralApi:
    """What the server is and who is calling."""

    def __init__(self, settings: Settings, sign_in: CompanySignIn | None, queue: JobQueue) -> None:
        self.settings = settings
        self.sign_in = sign_in
        self.queue = queue

    def routes(self) -> list[web.RouteDef]:
        return [
            web.get("/healthz", self.health),
            web.get("/v1/info", self.info),
            web.get("/v1/whoami", self.whoami),
        ]

    async def health(self, request: web.Request) -> web.Response:
        return web.json_response({"ok": True, "enabled": self.settings.enabled, "queued": len(self.queue)})

    async def info(self, request: web.Request) -> web.Response:
        body: dict[str, object] = {
            "name": "DevFactory",
            "version": API_VERSION,
            "mode": self.settings.mode,
            "auth": auth_kind(self.settings),
            "enabled": self.settings.enabled,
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
            "auth": caller.auth,
            "mode": self.settings.mode,
            "models": {"strong": models.strong, "fast": models.fast},
        })


class AssistApi:
    """The assistant of the IDEs: answered within the same call."""

    def __init__(self, settings: Settings, client_factory: ClientFactory) -> None:
        self.settings = settings
        self.client_factory = client_factory
        self.slots = asyncio.Semaphore(max(1, settings.assist_concurrency))

    def routes(self) -> list[web.RouteDef]:
        return [
            web.post("/v1/assist/ask", self.ask),
            web.post("/v1/assist/ask/stream", self.ask_stream),
            web.post("/v1/assist/agent/stream", self.agent_stream),
            web.post("/v1/assist/propose", self.propose),
            web.post("/v1/assist/review", self.review),
            web.post("/v1/assist/guide", self.guide),
        ]

    async def ask(self, request: web.Request) -> web.Response:
        async def answer(settings: Settings, factory: ClientFactory, body: dict) -> tuple[dict, int]:
            text, tokens = await assist.ask(settings, factory, body)
            return {"answer": text, "tokens": tokens}, tokens

        return await self._answer(request, "ask", answer)

    async def propose(self, request: web.Request) -> web.Response:
        return await self._answer(request, "propose", self._as_dict(assist.propose))

    async def review(self, request: web.Request) -> web.Response:
        return await self._answer(request, "review", self._as_dict(assist.review))

    async def guide(self, request: web.Request) -> web.Response:
        return await self._answer(request, "guide", self._as_dict(project_guide.write_part))

    async def agent_stream(self, request: web.Request) -> web.StreamResponse:
        """One turn of the agent mode. As ask_stream, with the tools that act (devfactory.tools)."""
        if not self.settings.agent:
            return json_error(403, "The agent mode is switched off on this server.")
        return await self.ask_stream(request, agent=True)

    async def ask_stream(self, request: web.Request, agent: bool = False) -> web.StreamResponse:
        """Like ask, answered as it is written: one JSON object per line (application/x-ndjson).

        {"delta": "text"} ... then {"done": true, "tokens": n}, or {"calls": [...], "tokens": n} if the model needs to
        look at something in the project first (devfactory.tools), or {"error": "...", "status": n} if it fails
        once started. Errors found before anything is sent are ordinary JSON responses.
        """
        if not self.settings.enabled:
            return json_error(503, SWITCHED_OFF)
        body = await read_json(request)
        try:
            stream = assist.AskStream(self.settings, self.client_factory, body, agent=agent)
        except Exception as exc:
            return json_error(*self._failure(exc, "ask"))
        response = web.StreamResponse(headers={"Content-Type": "application/x-ndjson", "Cache-Control": "no-cache"})
        await response.prepare(request)

        async def send(item: dict) -> None:
            await response.write((json.dumps(item, ensure_ascii=False) + "\n").encode("utf-8"))

        async with self.slots:
            try:
                async for piece in stream.pieces():
                    await send({"delta": piece})
                end = {"calls": [dataclasses.asdict(call) for call in stream.calls]} if stream.calls else {"done": True}
                await send({**end, "tokens": stream.meter.used})
                log.info("assist %s (stream) by %s: %d tokens", "agent" if agent else "ask", request[CALLER].name, stream.meter.used)
            except (ConnectionResetError, asyncio.CancelledError):
                raise  # the IDE went away
            except Exception as exc:
                status, message = self._failure(exc, "ask")
                await send({"error": message, "status": status})
        await response.write_eof()
        return response

    async def _answer(self, request: web.Request, name: str, action) -> web.Response:
        if not self.settings.enabled:
            return json_error(503, SWITCHED_OFF)
        body = await read_json(request)
        try:
            async with self.slots:
                result, tokens = await action(self.settings, self.client_factory, body)
        except Exception as exc:
            return json_error(*self._failure(exc, name))
        log.info("assist %s by %s: %d files, %d tokens", name, request[CALLER].name, len(body.get("files") or []), tokens)
        return web.json_response(result)

    @staticmethod
    def _as_dict(action):
        """Adapts an action that returns a dataclass with its tokens."""

        async def run(settings: Settings, factory: ClientFactory, body: dict) -> tuple[dict, int]:
            result = await action(settings, factory, body)
            return dataclasses.asdict(result), result.tokens

        return run

    @staticmethod
    def _failure(exc: Exception, name: str) -> tuple[int, str]:
        status, message = describe_failure(exc)
        if status >= 500:
            log.error("assist %s failed", name, exc_info=exc)
        return status, message


class JobsApi:
    """Full tasks. Developers only see their own; a service caller sees them all."""

    def __init__(self, settings: Settings, store: JobStore, queue: JobQueue) -> None:
        self.settings = settings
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
        if not self.settings.enabled:
            return json_error(503, SWITCHED_OFF)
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
        summary = [{**{k: job.get(k) for k in LISTED_FIELDS}, "prompt": job["prompt"][:300]} for job in reversed(jobs)]
        return web.json_response({"jobs": summary})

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


def create_app(settings: Settings) -> web.Application:
    settings.check_server()
    client_factory = create_client_factory(settings)
    sign_in = CompanySignIn(settings.sign_in) if settings.sign_in.enabled else None
    store = JobStore(settings.data_dir)
    queue = JobQueue(settings, client_factory, store)

    async def job_worker(app: web.Application):
        queue.recover()
        worker = asyncio.create_task(queue.work())
        yield
        worker.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await worker

    app = web.Application(middlewares=[authentication(settings, sign_in)], client_max_size=settings.max_request_bytes)
    app.add_routes(GeneralApi(settings, sign_in, queue).routes())
    app.add_routes(AssistApi(settings, client_factory).routes())
    app.add_routes(JobsApi(settings, store, queue).routes())
    app.cleanup_ctx.append(job_worker)
    return app


def serve(settings: Settings) -> None:
    app = create_app(settings)
    log.info("mode %s, sign-in: %s", settings.mode, auth_kind(settings))
    web.run_app(app, host=settings.host, port=settings.port)

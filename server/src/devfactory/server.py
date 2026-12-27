"""HTTP API used by Visual Studio, VS Code, GitHub Actions and the command line.

    GET  /healthz                     no authentication
    GET  /v1/info                     no authentication: how to sign in, which actions exist
    GET  /v1/whoami                   who the server thinks you are
    POST /v1/assist/ask               answer a question about some files           (immediate)
    POST /v1/assist/ask/stream        the same, sent as it is written (NDJSON)     (immediate)
    POST /v1/assist/propose           propose changes to some files                (immediate)
    POST /v1/assist/review            review a diff                                (immediate)
    POST /v1/jobs                     {"prompt": "...", "languages": ["en", "fr"]}  (queued)
    GET  /v1/jobs                     your latest jobs
    GET  /v1/jobs/{id}                status, progress and result
    POST /v1/jobs/{id}/cancel         stop a queued or running job
    GET  /v1/jobs/{id}/artifacts.zip  task.txt, report.txt and the project

Authentication (DEVFACTORY_FOUNDRY_AUTH):
    user     "Authorization: Bearer <the developer's Foundry token>". The server checks it with Foundry,
             uses it for the model calls of that request and never stores it. It keeps no Foundry secret.
    service  "Authorization: Bearer <DEVFACTORY_API_TOKEN>"; the server uses its own Foundry credentials, or a
             model that needs no Foundry (DEVFACTORY_PROVIDER=vllm).
    mixed    both: the API token means a service caller (GitHub Actions), anything else a user token.

Jobs run one at a time; assistant requests run alongside them, a few at a time.
"""

from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import hmac
import io
import json
import logging
import re
import uuid
import zipfile
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path

from aiohttp import web
from openai import APIConnectionError

from devfactory import assist, foundry
from devfactory.config import ConfigError, Settings, parse_languages
from devfactory.files import FileProtocolError
from devfactory.llm import BudgetExceeded, ClientFactory, make_client_factory
from devfactory.workflow import run_job

log = logging.getLogger("devfactory")

VERSION = "2"
MAX_PROMPT_CHARS = 20_000
MAX_QUEUED = 20
MAX_LISTED = 50
OPEN_PATHS = ("/healthz", "/v1/info")
SERVICE_USER = "service"
_JOB_ID = re.compile(r"[0-9a-f]{32}")
# How vLLM and OpenAI say that the prompt plus the answer exceed the model's context.
_TOO_LONG = re.compile(r"context length|context window|maximum model length|max_model_len", re.IGNORECASE)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _error(status: int, message: str, **extra: object) -> web.Response:
    return web.json_response({"error": message, **extra}, status=status)


def _assist_failure(exc: BaseException, name: str, provider: str) -> tuple[int, str, dict[str, object]]:
    """HTTP status, message and extra fields for an assistant request that failed."""
    if isinstance(exc, assist.AssistError):
        return 400, str(exc), {}
    if isinstance(exc, FileProtocolError):
        return 502, f"The model's answer could not be used: {exc}", {}
    if isinstance(exc, BudgetExceeded):
        return 413, str(exc), {}
    if isinstance(exc, ConfigError):
        return 503, str(exc), {}
    status, reason = _upstream_error(exc)
    if status == 400 and _TOO_LONG.search(reason):
        return 413, (
            "The request does not fit in the model's context: send fewer or smaller files, "
            "or lower DEVFACTORY_MAX_OUTPUT_TOKENS on the server."
        ), {}
    if provider != "foundry":
        # Never a 401 here: the IDE would blame the developer's token for a problem of the server.
        message = {
            401: "The model server rejected this server's key: check it (VLLM_API_KEY for vLLM).",
            403: "The model server does not let this server use the model.",
            404: "The model server does not have that model: check DEVFACTORY_MODEL_STRONG and DEVFACTORY_MODEL_FAST.",
            429: "The model server is busy: try again in a minute.",
        }.get(status or 0)
        if message is None and _unreachable(exc):
            message = "The model server could not be reached: check that it is running."
        if message:
            log.warning("assist %s failed: %s (%s)", name, message, reason[:300])
            return 429 if status == 429 else 502, message, {}
    elif status == 401:
        return 401, "Foundry rejected your sign-in: sign in again.", {"auth": "foundry"}
    elif status == 403:
        return 403, "Foundry does not let you use this model.", {}
    elif status == 429:
        return 429, "Foundry's usage limit was reached: try again in a minute.", {}
    log.error("assist %s failed", name, exc_info=exc)
    return 502, f"The model service failed ({type(exc).__name__}).", {}


def _chain(exc: BaseException) -> Iterator[BaseException]:
    """The exception, the ones it carries as arguments and the ones that caused it."""
    seen = 0
    current: BaseException | None = exc
    while current is not None and seen < 10:
        yield current
        yield from (arg for arg in getattr(current, "args", ()) if isinstance(arg, BaseException))
        current = current.__cause__ or current.__context__
        seen += 1


def _upstream_error(exc: BaseException) -> tuple[int | None, str]:
    """HTTP status and text of the model provider's error, if one is buried in the exception chain."""
    for error in _chain(exc):
        status = getattr(error, "status_code", None)
        if isinstance(status, int):
            return status, str(error)
    return None, str(exc)


def _unreachable(exc: BaseException) -> bool:
    return any(isinstance(error, (APIConnectionError, ConnectionError)) for error in _chain(exc))


class JobStore:
    """One folder per job; job.json is the record, so jobs survive a restart. Tokens are never saved."""

    def __init__(self, data_dir: Path) -> None:
        self.root = data_dir / "jobs"
        self.root.mkdir(parents=True, exist_ok=True)

    def path(self, job_id: str) -> Path:
        return self.root / job_id

    def save(self, job: dict) -> None:
        folder = self.path(job["id"])
        folder.mkdir(parents=True, exist_ok=True)
        temporary = folder / "job.json.tmp"
        temporary.write_text(json.dumps(job, indent=2, ensure_ascii=False), encoding="utf-8")
        temporary.replace(folder / "job.json")

    def load(self, job_id: str) -> dict | None:
        if not _JOB_ID.fullmatch(job_id):
            return None
        record = self.path(job_id) / "job.json"
        return json.loads(record.read_text(encoding="utf-8")) if record.exists() else None

    def all(self) -> list[dict]:
        jobs = [self.load(p.name) for p in self.root.iterdir() if p.is_dir()]
        return sorted((j for j in jobs if j), key=lambda j: j["created"])


def zip_job(folder: Path) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(folder.rglob("*")):
            if file.is_file() and file.name != "job.json" and "__pycache__" not in file.parts:
                archive.write(file, file.relative_to(folder).as_posix())
    return buffer.getvalue()


class Service:
    def __init__(self, settings: Settings, client_factory: ClientFactory | None, user_check: foundry.UserCheck) -> None:
        self.settings = settings
        self.client_factory = client_factory  # None: no model access of its own (user mode)
        self.user_check = user_check
        self.store = JobStore(settings.data_dir)
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self.job_tokens: dict[str, str] = {}  # in memory only, until the job ends
        self.running: tuple[str, asyncio.Task] | None = None
        self.cancelling: set[str] = set()
        self.assist_slots = asyncio.Semaphore(max(1, settings.assist_concurrency))

    def factory_for(self, token: str | None) -> ClientFactory:
        if token and self.settings.provider == "foundry":
            return make_client_factory(self.settings, user_token=token)
        if self.client_factory is None:
            raise ConfigError("This server has no Foundry credentials of its own: sign in to Foundry from the IDE.")
        return self.client_factory

    # --- Jobs ------------------------------------------------------------------
    def recover(self) -> None:
        for job in self.store.all():
            if job["status"] == "queued" and job.get("auth") == "user":
                # The developer's token was only in memory.
                job.update(status="error", error="The server restarted before this job ran: send it again.",
                           finished=_now())
                self.store.save(job)
            elif job["status"] == "queued":
                self.queue.put_nowait(job["id"])
            elif job["status"] == "running":
                job.update(status="error", error="The server restarted during this job.", finished=_now())
                self.store.save(job)

    async def worker(self) -> None:
        while True:
            job_id = await self.queue.get()
            try:
                job = self.store.load(job_id)
                if job is None or job["status"] != "queued":
                    continue
                task = asyncio.create_task(self._process(job))
                self.running = (job_id, task)
                try:
                    await task
                except asyncio.CancelledError:
                    if job_id not in self.cancelling:
                        raise  # the server is stopping
                    job = self.store.load(job_id) or job
                    job.update(status="cancelled", finished=_now())
                    self.store.save(job)
            except asyncio.CancelledError:
                raise
            except Exception:  # the worker must outlive any single job
                log.exception("job %s could not be processed", job_id)
            finally:
                self.running = None
                self.cancelling.discard(job_id)
                self.job_tokens.pop(job_id, None)
                self.queue.task_done()

    async def _process(self, job: dict) -> None:
        job_id = job["id"]
        job.update(status="running", started=_now())
        self.store.save(job)

        def progress(line: str) -> None:
            log.info("job %s %s", job_id, line)
            job["progress"].append(f"{_now()} {line}")
            self.store.save(job)

        settings = dataclasses.replace(self.settings, translate_to=tuple(job["languages"]))
        try:
            factory = self.factory_for(self.job_tokens.get(job_id))
            result = await run_job(job["prompt"], settings, factory, self.store.path(job_id), progress)
        except Exception as exc:
            log.exception("job %s failed", job_id)
            job.update(status="error", error=f"{type(exc).__name__}: {exc}"[:2000])
        else:
            job.update(status="done", result=dataclasses.asdict(result))
        job["finished"] = _now()
        self.store.save(job)

    # --- HTTP: general -------------------------------------------------------
    async def health(self, request: web.Request) -> web.Response:
        return web.json_response({"ok": True, "enabled": self.settings.enabled, "queued": self.queue.qsize()})

    async def info(self, request: web.Request) -> web.Response:
        s = self.settings
        body: dict[str, object] = {
            "name": "DevFactory",
            "version": VERSION,
            "auth": s.foundry_auth,
            "enabled": s.enabled,
            "kinds": list(assist.KINDS),
            "features": ["ask_stream"],
            "languages": list(parse_languages(list(s.translate_to)) or ()),
        }
        if s.accepts_user_tokens:
            base = s.foundry_url.rstrip("/")
            body["foundry"] = {
                "url": base,
                "authorize_url": base + "/multipass/api/oauth2/authorize",
                "token_url": base + "/multipass/api/oauth2/token",
                "client_id": s.foundry_oauth_client_id,
                "scopes": s.foundry_oauth_scopes,
                "redirect_uri": s.foundry_oauth_redirect_uri,
            }
        return web.json_response(body)

    async def whoami(self, request: web.Request) -> web.Response:
        models = {"strong": self.settings.model_strong, "fast": self.settings.model_fast or self.settings.model_strong}
        return web.json_response({
            "user": request["user"],
            "auth": "foundry" if request.get("foundry_token") else "service",
            "provider": self.settings.provider,
            "models": models,
        })

    async def _json(self, request: web.Request) -> dict:
        try:
            body = await request.json()
        except (ValueError, UnicodeDecodeError):
            raise web.HTTPBadRequest(text='{"error": "Send a JSON object."}', content_type="application/json")
        if not isinstance(body, dict):
            raise web.HTTPBadRequest(text='{"error": "Send a JSON object."}', content_type="application/json")
        return body

    # --- HTTP: assistant -----------------------------------------------------
    async def _assist(self, request: web.Request, name: str, action) -> web.Response:
        if not self.settings.enabled:
            return _error(503, "The agents are switched off.")
        body = await self._json(request)
        try:
            factory = self.factory_for(request.get("foundry_token"))
            async with self.assist_slots:
                result = await action(self.settings, factory, body)
        except Exception as exc:
            status, message, extra = _assist_failure(exc, name, self.settings.provider)
            return _error(status, message, **extra)
        tokens = result[1] if isinstance(result, tuple) else result.tokens
        files = body.get("files") if isinstance(body.get("files"), list) else []
        log.info("assist %s by %s: %d files, %d tokens", name, request["user"], len(files), tokens)
        if isinstance(result, tuple):
            return web.json_response({"answer": result[0], "tokens": tokens})
        return web.json_response(dataclasses.asdict(result))

    async def assist_ask(self, request: web.Request) -> web.Response:
        return await self._assist(request, "ask", assist.ask)

    async def assist_ask_stream(self, request: web.Request) -> web.StreamResponse:
        """Like assist/ask, answered as it is written: one JSON object per line (application/x-ndjson).

        {"delta": "text"} ... then {"done": true, "tokens": n}, or {"error": "...", "status": n} if it fails
        once started. Errors found before anything is sent are ordinary JSON responses.
        """
        if not self.settings.enabled:
            return _error(503, "The agents are switched off.")
        body = await self._json(request)
        try:
            stream = assist.AskStream(self.settings, self.factory_for(request.get("foundry_token")), body)
        except Exception as exc:
            status, message, extra = _assist_failure(exc, "ask", self.settings.provider)
            return _error(status, message, **extra)
        response = web.StreamResponse(headers={"Content-Type": "application/x-ndjson", "Cache-Control": "no-cache"})
        await response.prepare(request)

        async def send(item: dict) -> None:
            await response.write((json.dumps(item, ensure_ascii=False) + "\n").encode("utf-8"))

        async with self.assist_slots:
            try:
                async for piece in stream.pieces():
                    await send({"delta": piece})
                await send({"done": True, "tokens": stream.meter.used})
                log.info("assist ask (stream) by %s: %d tokens", request["user"], stream.meter.used)
            except (ConnectionResetError, asyncio.CancelledError):
                raise  # the IDE went away
            except Exception as exc:
                status, message, extra = _assist_failure(exc, "ask", self.settings.provider)
                await send({"error": message, "status": status, **extra})
        await response.write_eof()
        return response

    async def assist_propose(self, request: web.Request) -> web.Response:
        return await self._assist(request, "propose", assist.propose)

    async def assist_review(self, request: web.Request) -> web.Response:
        return await self._assist(request, "review", assist.review)

    # --- HTTP: jobs ------------------------------------------------------------
    async def create(self, request: web.Request) -> web.Response:
        if not self.settings.enabled:
            return _error(503, "The agents are switched off.")
        if self.queue.qsize() >= MAX_QUEUED:
            return _error(429, "The queue is full, try later.")
        try:
            body = await request.json()
            prompt = body["prompt"].strip()
            languages = parse_languages(body.get("languages", list(self.settings.translate_to)))
        except ConfigError as exc:
            return _error(400, str(exc))
        except (ValueError, KeyError, TypeError, AttributeError):
            return _error(400, 'Send JSON like {"prompt": "...", "languages": ["en"]}')
        if not 0 < len(prompt) <= MAX_PROMPT_CHARS:
            return _error(400, f"The prompt must have 1 to {MAX_PROMPT_CHARS} characters.")
        token = request.get("foundry_token")
        if token is None and self.client_factory is None:
            return _error(401, "Sign in to Foundry from the IDE.", auth="foundry")

        job = {
            "id": uuid.uuid4().hex,
            "status": "queued",
            "created": _now(),
            "user": request["user"],
            "auth": "user" if token else "service",
            "prompt": prompt,
            "languages": list(languages),
            "progress": [],
        }
        self.store.save(job)
        if token:
            self.job_tokens[job["id"]] = token
        self.queue.put_nowait(job["id"])
        return web.json_response({"id": job["id"], "status": "queued"}, status=202)

    def _visible(self, request: web.Request, job: dict) -> bool:
        return request["user"] == SERVICE_USER or job.get("user") == request["user"]

    def _find(self, request: web.Request) -> dict:
        job = self.store.load(request.match_info["job_id"])
        if job is None or not self._visible(request, job):
            raise web.HTTPNotFound(text='{"error": "No such job."}', content_type="application/json")
        return job

    async def list_jobs(self, request: web.Request) -> web.Response:
        jobs = [j for j in self.store.all() if self._visible(request, j)][-MAX_LISTED:]
        fields = ("id", "status", "created", "started", "finished", "user", "languages", "error")
        summary = [{**{k: j.get(k) for k in fields}, "prompt": j["prompt"][:300]} for j in reversed(jobs)]
        return web.json_response({"jobs": summary})

    async def show(self, request: web.Request) -> web.Response:
        return web.json_response(self._find(request))

    async def cancel(self, request: web.Request) -> web.Response:
        job = self._find(request)
        if job["status"] == "queued":
            job.update(status="cancelled", finished=_now())
            self.store.save(job)
            self.job_tokens.pop(job["id"], None)
        elif job["status"] == "running" and self.running and self.running[0] == job["id"]:
            self.cancelling.add(job["id"])
            self.running[1].cancel()
        else:
            return _error(409, f"The job is already {job['status']}.")
        return web.json_response({"id": job["id"], "status": "cancelling"}, status=202)

    async def artifacts(self, request: web.Request) -> web.Response:
        job = self._find(request)
        if job["status"] not in ("done", "error", "cancelled"):
            return _error(409, "The job has not finished.")
        data = await asyncio.to_thread(zip_job, self.store.path(job["id"]))
        headers = {"Content-Disposition": f'attachment; filename="devfactory-{job["id"][:8]}.zip"'}
        return web.Response(body=data, content_type="application/zip", headers=headers)


def create_app(
    settings: Settings,
    client_factory: ClientFactory | None = None,
    user_check: foundry.UserCheck | None = None,
) -> web.Application:
    settings.check_server()
    if client_factory is None and (settings.accepts_service_callers or settings.provider != "foundry"):
        client_factory = make_client_factory(settings)
    check = user_check or foundry.UserCheck(settings.foundry_url, settings.foundry_whoami_path)
    service = Service(settings, client_factory, check)

    def bearer(request: web.Request) -> str:
        header = request.headers.get("Authorization", "")
        return header[7:].strip() if header[:7].lower() == "bearer " else ""

    @web.middleware
    async def authenticate(request: web.Request, handler):
        if request.path in OPEN_PATHS:
            return await handler(request)
        token = bearer(request)
        is_api_token = bool(settings.api_token) and hmac.compare_digest(token.encode(), settings.api_token.encode())
        open_service = not settings.api_token and not (settings.accepts_user_tokens and token)
        if settings.accepts_service_callers and (is_api_token or open_service):
            request["user"], request["foundry_token"] = SERVICE_USER, None
            return await handler(request)
        if settings.accepts_user_tokens and token:
            try:
                user = await service.user_check.user(token)
            except Exception as exc:
                log.warning("cannot check a Foundry token: %s", type(exc).__name__)
                return _error(502, "Foundry could not be reached to check your sign-in.")
            if user is None:
                return _error(401, "Foundry rejected your sign-in: sign in again.", auth="foundry")
            request["user"], request["foundry_token"] = user, token
            return await handler(request)
        if settings.accepts_user_tokens:
            return _error(401, "Sign in to Foundry from the IDE.", auth="foundry")
        return _error(401, "Missing or wrong token.")

    async def background(app: web.Application):
        service.recover()
        worker = asyncio.create_task(service.worker())
        yield
        worker.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await worker

    app = web.Application(middlewares=[authenticate], client_max_size=settings.max_request_bytes)
    app.add_routes(
        [
            web.get("/healthz", service.health),
            web.get("/v1/info", service.info),
            web.get("/v1/whoami", service.whoami),
            web.post("/v1/assist/ask", service.assist_ask),
            web.post("/v1/assist/ask/stream", service.assist_ask_stream),
            web.post("/v1/assist/propose", service.assist_propose),
            web.post("/v1/assist/review", service.assist_review),
            web.post("/v1/jobs", service.create),
            web.get("/v1/jobs", service.list_jobs),
            web.get("/v1/jobs/{job_id}", service.show),
            web.post("/v1/jobs/{job_id}/cancel", service.cancel),
            web.get("/v1/jobs/{job_id}/artifacts.zip", service.artifacts),
        ]
    )
    app.cleanup_ctx.append(background)
    app["service"] = service
    return app


def serve(settings: Settings) -> None:
    web.run_app(create_app(settings), host=settings.host, port=settings.port)

"""HTTP API used by Visual Studio, VS Code, GitHub Actions and the command line.

    GET  /healthz                     no authentication
    POST /v1/jobs                     {"prompt": "...", "languages": ["en", "fr"]}
    GET  /v1/jobs/{id}                status, progress and result
    GET  /v1/jobs/{id}/artifacts.zip  task.txt, report.txt and the project

Jobs run one at a time: a single GPU serves one agent chain well, not several.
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
from datetime import datetime, timezone
from pathlib import Path

from aiohttp import web

from devfactory.config import ConfigError, Settings, parse_languages
from devfactory.llm import ClientFactory, make_client_factory
from devfactory.workflow import run_job

log = logging.getLogger("devfactory")

MAX_PROMPT_CHARS = 20_000
MAX_QUEUED = 20
_JOB_ID = re.compile(r"[0-9a-f]{32}")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class JobStore:
    """One folder per job; job.json is the record, so jobs survive a restart."""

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
    def __init__(self, settings: Settings, client_factory: ClientFactory) -> None:
        self.settings = settings
        self.client_factory = client_factory
        self.store = JobStore(settings.data_dir)
        self.queue: asyncio.Queue[str] = asyncio.Queue()

    def recover(self) -> None:
        for job in self.store.all():
            if job["status"] == "queued":
                self.queue.put_nowait(job["id"])
            elif job["status"] == "running":
                job.update(status="error", error="The server restarted during this job.", finished=_now())
                self.store.save(job)

    async def worker(self) -> None:
        while True:
            job_id = await self.queue.get()
            try:
                await self._process(job_id)
            except Exception:  # the worker must outlive any single job
                log.exception("job %s could not be processed", job_id)
            finally:
                self.queue.task_done()

    async def _process(self, job_id: str) -> None:
        job = self.store.load(job_id)
        if job is None:
            return
        job.update(status="running", started=_now())
        self.store.save(job)

        def progress(line: str) -> None:
            log.info("job %s %s", job_id, line)
            job["progress"].append(f"{_now()} {line}")
            self.store.save(job)

        settings = dataclasses.replace(self.settings, translate_to=tuple(job["languages"]))
        try:
            result = await run_job(job["prompt"], settings, self.client_factory, self.store.path(job_id), progress)
        except Exception as exc:
            log.exception("job %s failed", job_id)
            job.update(status="error", error=f"{type(exc).__name__}: {exc}"[:2000])
        else:
            job.update(status="done", result=dataclasses.asdict(result))
        job["finished"] = _now()
        self.store.save(job)

    # --- HTTP ----------------------------------------------------------------
    async def health(self, request: web.Request) -> web.Response:
        return web.json_response({"ok": True, "enabled": self.settings.enabled, "queued": self.queue.qsize()})

    async def create(self, request: web.Request) -> web.Response:
        if not self.settings.enabled:
            return web.json_response({"error": "The agents are switched off."}, status=503)
        if self.queue.qsize() >= MAX_QUEUED:
            return web.json_response({"error": "The queue is full, try later."}, status=429)
        try:
            body = await request.json()
            prompt = body["prompt"].strip()
            languages = parse_languages(body.get("languages", list(self.settings.translate_to)))
        except ConfigError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except (ValueError, KeyError, TypeError, AttributeError):
            return web.json_response({"error": 'Send JSON like {"prompt": "...", "languages": ["en"]}'}, status=400)
        if not 0 < len(prompt) <= MAX_PROMPT_CHARS:
            return web.json_response({"error": f"The prompt must have 1 to {MAX_PROMPT_CHARS} characters."}, status=400)

        job = {
            "id": uuid.uuid4().hex,
            "status": "queued",
            "created": _now(),
            "prompt": prompt,
            "languages": list(languages),
            "progress": [],
        }
        self.store.save(job)
        self.queue.put_nowait(job["id"])
        return web.json_response({"id": job["id"], "status": "queued"}, status=202)

    def _find(self, request: web.Request) -> dict:
        job = self.store.load(request.match_info["job_id"])
        if job is None:
            raise web.HTTPNotFound(text='{"error": "No such job."}', content_type="application/json")
        return job

    async def show(self, request: web.Request) -> web.Response:
        return web.json_response(self._find(request))

    async def artifacts(self, request: web.Request) -> web.Response:
        job = self._find(request)
        if job["status"] not in ("done", "error"):
            return web.json_response({"error": "The job has not finished."}, status=409)
        data = await asyncio.to_thread(zip_job, self.store.path(job["id"]))
        headers = {"Content-Disposition": f'attachment; filename="devfactory-{job["id"][:8]}.zip"'}
        return web.Response(body=data, content_type="application/zip", headers=headers)


def create_app(settings: Settings, client_factory: ClientFactory | None = None) -> web.Application:
    settings.check_server()
    service = Service(settings, client_factory or make_client_factory(settings))

    @web.middleware
    async def authenticate(request: web.Request, handler):
        if settings.api_token and request.path != "/healthz":
            expected = f"Bearer {settings.api_token}".encode()
            if not hmac.compare_digest(request.headers.get("Authorization", "").encode(), expected):
                return web.json_response({"error": "Missing or wrong token."}, status=401)
        return await handler(request)

    async def background(app: web.Application):
        service.recover()
        worker = asyncio.create_task(service.worker())
        yield
        worker.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await worker

    app = web.Application(middlewares=[authenticate], client_max_size=128 * 1024)
    app.add_routes(
        [
            web.get("/healthz", service.health),
            web.post("/v1/jobs", service.create),
            web.get("/v1/jobs/{job_id}", service.show),
            web.get("/v1/jobs/{job_id}/artifacts.zip", service.artifacts),
        ]
    )
    app.cleanup_ctx.append(background)
    return app


def serve(settings: Settings) -> None:
    web.run_app(create_app(settings), host=settings.host, port=settings.port)

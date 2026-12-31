"""Full tasks, that wait in a queue."""

from __future__ import annotations

import asyncio

from aiohttp import web

from devfactory.api.common import read_json, refusal
from devfactory.auth import CALLER, json_error
from devfactory.config import ConfigError, Settings, parse_languages
from devfactory.jobs import FINISHED, JobQueue, JobStore, zip_job
from devfactory.usage import UsageLog

MAX_PROMPT_CHARS = 20_000
MAX_LISTED = 50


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

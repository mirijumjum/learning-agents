"""How the server is doing."""

from __future__ import annotations

from aiohttp import web

from devfactory.api.assistant import AssistApi
from devfactory.auth import CALLER, is_manager, json_error
from devfactory.config import Settings
from devfactory.jobs import JobQueue
from devfactory.metrics import CONTENT_TYPE, Metrics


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

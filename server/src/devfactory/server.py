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
    POST /v1/documents                an Excel, Word, PDF or PowerPoint file       (immediate)
    POST /api/messages                the messages of Microsoft Teams, with their own authentication (devfactory.teams)
    GET  /teams/files/{key}           a document made in Teams, for an hour: the address is the secret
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
import logging

from aiohttp import web

from devfactory import documents
from devfactory.agents import ClientFactory
from devfactory.api.assistant import AssistApi
from devfactory.api.general import GeneralApi
from devfactory.api.jobs import JobsApi
from devfactory.api.metrics import MetricsApi
from devfactory.api.team import TeamApi
from devfactory.api.usage import UsageApi
from devfactory.auth import auth_kind, authentication
from devfactory.config import Settings
from devfactory.jobs import JobQueue, JobStore
from devfactory.metrics import Metrics
from devfactory.model_link import ModelApi, ModelLink
from devfactory.signin import CompanySignIn
from devfactory.team import TeamLibrary
from devfactory.teams.bot import TeamsBot
from devfactory.usage import UsageLog

log = logging.getLogger("devfactory")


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
    if settings.documents:
        documents.check_look(settings)
    if settings.teams.enabled:
        bot = TeamsBot(settings, assistant)
        app.add_routes(bot.routes())
        app.on_shutdown.append(bot.close)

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
    log.info("mode %s, sign-in: %s, Teams: %s", settings.mode, auth_kind(settings), "on" if settings.teams.enabled else "off")
    # When the IDE cancels, the model stops and its turn is for somebody else.
    web.run_app(app, host=settings.host, port=settings.port, handler_cancellation=True)

"""The model behind the server: whether it is there, how much it can read, and changing it from the IDE.

Changing it is only for a server that listens on this computer alone and asks nobody who they are: in one that is
shared, anybody could send everybody's code somewhere else. What is chosen is kept in <data dir>/model.json and lasts
until the settings of the environment say something else.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import os
import time
from collections.abc import Callable
from urllib.parse import urlsplit

import httpx
from aiohttp import web

from devfactory.agents import ClientFactory
from devfactory.auth import auth_kind, json_error
from devfactory.backends import create_client_factory
from devfactory.config import LOOPBACK_HOSTS, ConfigError, ModelNames, Settings, with_path
from devfactory.metrics import Metrics

log = logging.getLogger("devfactory")

LOOK_SECONDS = 2.5  # the IDEs wait for this
OLLAMA_PORT = 11434
FRESH_SECONDS = 5.0  # however many IDEs ask, the model server is asked once in this time


@dataclasses.dataclass(frozen=True)
class Look:
    """What a look at a model server found. `context`: the tokens the model takes, if it says so."""

    state: str = ""  # "ok", "down", "missing" (it does not have the model) or "" (not known)
    models: tuple[str, ...] = ()
    context: int = 0


def can_change(settings: Settings) -> bool:
    return settings.mode != "palantir" and settings.listens_only_here and auth_kind(settings) == "none"


# --- What is kept ---------------------------------------------------------------------------------
def _of(settings: Settings) -> dict[str, str]:
    local = settings.local
    return {"mode": settings.mode, "url": local.url, "strong": local.models.strong, "fast": local.models.fast_or_none}


def with_model(settings: Settings, url: str, strong: str, fast: str = "") -> Settings:
    """The same settings with another local model. Raises ConfigError if it is not complete."""
    before = settings.local
    url = with_path(url.strip().rstrip("/"))
    same_place = urlsplit(url).netloc == urlsplit(before.url).netloc
    models = dataclasses.replace(before.models, strong=strong.strip(), fast_or_none=fast.strip())
    # A key never goes to another server.
    local = dataclasses.replace(before, url=url, models=models, api_key=before.api_key if same_place else "")
    local.check()
    filling = settings.filling
    if filling.url == before.url:  # it follows the model, unless it has a place of its own
        filling = dataclasses.replace(filling, url=url, api_key=filling.api_key if same_place else "")
    return dataclasses.replace(settings, mode="local", local=local, filling=filling)


def with_saved_model(settings: Settings) -> Settings:
    """The model chosen from the IDE, unless the environment has changed since."""
    if not can_change(settings):
        return settings
    try:
        saved = json.loads((settings.data_dir / "model.json").read_text(encoding="utf-8"))
        if saved["instead_of"] != _of(settings):
            return settings
        return with_model(settings, saved["url"], saved["strong"], saved["fast"])
    except FileNotFoundError:
        return settings
    except (OSError, ValueError, KeyError, TypeError, AttributeError, ConfigError) as exc:
        log.warning("model.json cannot be used (%s): the settings of the environment are", type(exc).__name__)
        return settings


# --- Looking --------------------------------------------------------------------------------------
def _number(value: object) -> int:
    return value if isinstance(value, int) and value > 0 else 0


async def look(url: str, api_key: str = "", model: str = "") -> Look:
    """Asks a model server for its models. It does not use any of them."""
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    try:
        async with httpx.AsyncClient(timeout=LOOK_SECONDS, headers=headers) as http:
            reply = await http.get(f"{url}/models")
            if reply.status_code >= 500:
                return Look("down")
            items = _items(reply, "data")
            models = tuple(sorted(str(item["id"]) for item in items if item.get("id")))
            if model and models and model not in models and f"{model}:latest" not in models:
                return Look("missing", models)
            context = next((_context(item) for item in items if item.get("id") == model), 0)
            if model and not context and items:
                context = await _ollama_context(http, url, model)
            return Look("ok", models, context)
    except (httpx.HTTPError, httpx.InvalidURL):
        return Look("down")


def _items(reply: httpx.Response, name: str) -> list[dict]:
    """The objects of a list in an answer; none if it is something else."""
    try:
        items = reply.json()[name] if reply.is_success else []
    except (ValueError, KeyError, TypeError):
        return []
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def _context(item: dict) -> int:
    """vLLM says it in its list of models."""
    return _number(item.get("max_model_len"))


async def _ollama_context(http: httpx.AsyncClient, url: str, model: str) -> int:
    """Ollama only knows it while the model is loaded."""
    try:
        running = _items(await http.get(f"{url.removesuffix('/v1')}/api/ps"), "models")
    except httpx.HTTPError:
        return 0
    return next((_number(item.get("context_length")) for item in running if item.get("name") in (model, f"{model}:latest")), 0)


def _expected_context(url: str) -> int:
    """What Ollama was told to use in this computer (`dev.ps1 local`), until it loads the model and says it."""
    asked = os.environ.get("OLLAMA_CONTEXT_LENGTH", "")
    here = urlsplit(url).hostname in LOOPBACK_HOSTS and urlsplit(url).port == OLLAMA_PORT
    return int(asked) if here and asked.isdecimal() else 0


# --- The one in use -------------------------------------------------------------------------------
class ModelLink:
    """Knows the model in use. `on_change` is called with the settings and the clients every time they are others."""

    def __init__(self, settings: Settings, metrics: Metrics | None = None) -> None:
        self._environment = settings
        self._metrics = metrics
        self._chosen = with_saved_model(settings)  # without what is worked out from the context
        self.settings = self._chosen
        self.client_factory: ClientFactory = create_client_factory(self.settings, metrics)
        self.on_change: Callable[[Settings, ClientFactory], None] = lambda settings, factory: None
        self._last = Look()
        self._looked_at = float("-inf")
        self._looking = asyncio.Lock()

    async def look(self) -> Look:
        """How the model is, and its limits up to date. Only a local one is looked at: the others are a paid service."""
        local = self._chosen.local
        if self._chosen.mode != "local":
            return Look()
        async with self._looking:
            if time.monotonic() - self._looked_at < FRESH_SECONDS:
                return self._last
            found = await look(local.url, local.api_key, local.models.strong)
            if local is not self._chosen.local:
                return self._last  # another was chosen meanwhile
            if found.state != "ok" and local.reserve_model:
                found = dataclasses.replace(found, state="ok")  # the other one answers
            # Ollama forgets it when it unloads the model: what was seen last is still right.
            found = dataclasses.replace(found, context=found.context or self._last.context or _expected_context(local.url))
            self._last, self._looked_at = found, time.monotonic()
            self._use(self._chosen.fitted(found.context))
            return found

    def _use(self, settings: Settings) -> None:
        if settings != self.settings:
            self.settings = settings
            self.on_change(settings, self.client_factory)

    def choose(self, url: str, strong: str, fast: str) -> None:
        """Uses another model from now on, and keeps it. What is being answered ends with the one it had."""
        chosen = with_model(self._chosen, url, strong, fast)
        factory = create_client_factory(chosen, self._metrics)
        kept = {"instead_of": _of(self._environment), **{k: v for k, v in _of(chosen).items() if k != "mode"}}
        chosen.data_dir.mkdir(parents=True, exist_ok=True)
        (chosen.data_dir / "model.json").write_text(json.dumps(kept, indent=2), encoding="utf-8")
        self._chosen, self.client_factory, self.settings = chosen, factory, chosen
        self._last, self._looked_at = Look(), float("-inf")
        self.on_change(chosen, factory)
        log.info("the model is now %s, at %s", strong, chosen.local.url)


class ModelApi:
    """Seeing and changing the model from the IDE."""

    def __init__(self, link: ModelLink) -> None:
        self._link = link

    def routes(self) -> list[web.RouteDef]:
        return [web.get("/v1/model", self.show), web.post("/v1/model/find", self.find), web.put("/v1/model", self.change)]

    def _refusal(self, request: web.Request) -> web.Response | None:
        # A web page open in the browser cannot send JSON to another place without asking first, and one whose name
        # was pointed at this computer brings its own name.
        if not can_change(self._link.settings) or request.url.host not in LOOPBACK_HOSTS:
            return json_error(403, "On this server, whoever takes care of it chooses the model.")
        if request.method != "GET" and request.content_type != "application/json":
            return json_error(415, "Send a JSON object.")
        return None

    async def _body(self, request: web.Request) -> dict[str, str]:
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or any(not isinstance(value, str) or len(value) > 500 for value in body.values()):
            raise ConfigError("Send a JSON object with texts.")
        return body

    async def _view(self) -> web.Response:
        found, settings = await self._link.look(), self._link.settings
        return web.json_response({
            **_of(settings), "state": found.state, "models": list(found.models), "context": found.context,
            "max_output_tokens": settings.max_output_tokens, "guide_chars": settings.guide_chars,
        })

    async def show(self, request: web.Request) -> web.Response:
        return self._refusal(request) or await self._view()

    async def find(self, request: web.Request) -> web.Response:
        """The models of a server, before choosing one: {"url": "..."}."""
        if refused := self._refusal(request):
            return refused
        try:
            place = with_model(self._link.settings, (await self._body(request)).get("url", ""), "any").local
        except ConfigError as exc:
            return json_error(400, str(exc))
        found = await look(place.url, place.api_key)
        if found.state == "down":
            return json_error(502, f"No model server answers at {place.url}. Is it started?")
        return web.json_response({"url": place.url, "models": list(found.models)})

    async def change(self, request: web.Request) -> web.Response:
        """{"url": "...", "strong": "...", "fast": "..."}. Nothing changes if the model is not there."""
        if refused := self._refusal(request):
            return refused
        try:
            body = await self._body(request)
            wanted = with_model(self._link.settings, body.get("url", ""), body.get("strong", ""), body.get("fast", "")).local
            for name in {wanted.models.strong, wanted.models.fast}:
                state = (await look(wanted.url, wanted.api_key, name)).state
                if state == "down":
                    return json_error(502, f"No model server answers at {wanted.url}. Is it started?")
                if state == "missing":
                    return json_error(400, f"The model server at {wanted.url} does not have the model {name}.")
            self._link.choose(wanted.url, wanted.models.strong, wanted.models.fast_or_none)
        except ConfigError as exc:
            return json_error(400, str(exc))
        return await self._view()

"""Palantir Foundry, through its LLM-provider compatible proxy.

Foundry exposes the OpenAI and Anthropic APIs under its own host and applies AIP governance
(zero data retention, georestriction, rate limits, usage in Resource Management):

    https://<host>/api/v2/llm/proxy/openai/v1/chat/completions
    https://<host>/api/v2/llm/proxy/anthropic/v1/messages

The "model" is the model's RID from the Model Catalog. The server always uses its own credentials, whoever
the developer is: a third-party application with client credentials, renewed here (recommended), or a fixed
token (for trying it out). They never leave this process.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable

import httpx
from agent_framework import SupportsChatGetResponse

from devfactory.agents import ClientFactory, client_per_model
from devfactory.backends.watched import NamedClient
from devfactory.config import ConfigError, PalantirSettings, Settings

SCOPE = "api:use-language-models-execute"
TOKEN_PATH = "/multipass/api/oauth2/token"
PROXY_PATHS = {"openai": "/api/v2/llm/proxy/openai/v1", "anthropic": "/api/v2/llm/proxy/anthropic"}
RENEW_BEFORE_SECONDS = 120


def create(settings: Settings) -> ClientFactory:
    settings.palantir.check()
    return client_per_model(settings.palantir.models, _client_maker(settings))


def create_reserve(settings: Settings) -> NamedClient | None:
    """Another model of the same Foundry, with the same credentials."""
    model = settings.palantir.reserve_model
    return NamedClient(model, _client_maker(settings)(model)) if model else None


def _client_maker(settings: Settings) -> Callable[[str], SupportsChatGetResponse]:
    palantir = settings.palantir
    credentials = Credentials(palantir)
    make = _anthropic_client if palantir.api == "anthropic" else _openai_client
    base_url = palantir.url + PROXY_PATHS[palantir.api]
    return lambda model: make(model, base_url, credentials, settings.request_timeout_seconds)


class Credentials:
    """The server's bearer token: fixed, or obtained with client credentials and renewed before it expires."""

    def __init__(self, palantir: PalantirSettings) -> None:
        self._settings = palantir
        self._token = palantir.token
        self._expires_at = float("inf") if palantir.token else 0.0
        self._lock = asyncio.Lock()

    async def token(self) -> str:
        async with self._lock:
            if time.time() >= self._expires_at - RENEW_BEFORE_SECONDS:
                await self._renew()
            return self._token

    async def anthropic_token(self, *, force_refresh: bool = False):
        """Token provider in the shape the Anthropic SDK expects."""
        from anthropic import AccessToken

        if force_refresh and not self._settings.token:
            self._expires_at = 0.0
        # expires_at=0: this class caches, so the SDK asks again before every request.
        return AccessToken(token=await self.token(), expires_at=0)

    async def _renew(self) -> None:
        form = {
            "grant_type": "client_credentials",
            "client_id": self._settings.client_id,
            "client_secret": self._settings.client_secret,
            "scope": SCOPE,
        }
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post(self._settings.url + TOKEN_PATH, data=form)
        if response.status_code != 200:
            # Never echo the body: some identity servers repeat the request in their errors.
            raise ConfigError(f"Palantir refused the server's client credentials (HTTP {response.status_code}).")
        body = response.json()
        self._token = body["access_token"]
        self._expires_at = time.time() + int(body.get("expires_in", 3600))


def _openai_client(model: str, base_url: str, credentials: Credentials, timeout: int) -> SupportsChatGetResponse:
    from agent_framework.openai import OpenAIChatCompletionClient
    from openai import AsyncOpenAI

    sdk = AsyncOpenAI(api_key=credentials.token, base_url=base_url, timeout=timeout)
    return OpenAIChatCompletionClient(model=model, async_client=sdk)


def _anthropic_client(model: str, base_url: str, credentials: Credentials, timeout: int) -> SupportsChatGetResponse:
    try:
        from agent_framework.anthropic import AnthropicClient
        from anthropic import AsyncAnthropic
    except ImportError as exc:
        raise ConfigError("Claude models need an extra: pip install '.[anthropic]'") from exc

    sdk = AsyncAnthropic(credentials=credentials.anthropic_token, base_url=base_url, timeout=timeout)
    return AnthropicClient(model=model, anthropic_client=sdk)

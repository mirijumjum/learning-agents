"""Palantir Foundry as the model provider, through its LLM-provider compatible proxy.

Foundry exposes the OpenAI and Anthropic APIs under its own host and applies AIP governance
(zero data retention, georestriction, rate limits, usage in Resource Management):

    https://<host>/api/v2/llm/proxy/openai/v1/chat/completions
    https://<host>/api/v2/llm/proxy/anthropic/v1/messages

The "model" is the model's RID from the Model Catalog. Authentication is a Foundry bearer token:
- the signed-in developer's own token, sent by the IDE with each request (DEVFACTORY_FOUNDRY_AUTH=user):
  the server keeps no Foundry secret at all;
- or the server's own: a fixed token (FOUNDRY_TOKEN, for trying it out) or a third-party application
  with client credentials (FOUNDRY_CLIENT_ID + FOUNDRY_CLIENT_SECRET), renewed here.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import time

import httpx

from devfactory.config import ConfigError

SCOPE = "api:use-language-models-execute"
TOKEN_PATH = "/multipass/api/oauth2/token"
RENEW_BEFORE_SECONDS = 120


def proxy_base_url(foundry_url: str, api: str) -> str:
    base = foundry_url.rstrip("/")
    return f"{base}/api/v2/llm/proxy/openai/v1" if api == "openai" else f"{base}/api/v2/llm/proxy/anthropic"


class FoundryToken:
    """Bearer token for Foundry: fixed, or obtained with client credentials and renewed before it expires."""

    def __init__(
        self,
        foundry_url: str,
        *,
        token: str = "",
        client_id: str = "",
        client_secret: str = "",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        if not token and not (client_id and client_secret):
            raise ConfigError("Set FOUNDRY_TOKEN, or FOUNDRY_CLIENT_ID and FOUNDRY_CLIENT_SECRET.")
        self._url = foundry_url.rstrip("/") + TOKEN_PATH
        self._fixed = token
        self._client_id = client_id
        self._client_secret = client_secret
        self._transport = transport
        self._token = ""
        self._expires_at = 0.0
        self._lock = asyncio.Lock()

    @classmethod
    def from_env(cls, foundry_url: str) -> FoundryToken:
        return cls(
            foundry_url,
            token=os.environ.get("FOUNDRY_TOKEN", "").strip(),
            client_id=os.environ.get("FOUNDRY_CLIENT_ID", "").strip(),
            client_secret=os.environ.get("FOUNDRY_CLIENT_SECRET", "").strip(),
        )

    async def get(self) -> str:
        if self._fixed:
            return self._fixed
        async with self._lock:
            if not self._token or time.time() >= self._expires_at - RENEW_BEFORE_SECONDS:
                await self._renew()
            return self._token

    async def _renew(self) -> None:
        form = {
            "grant_type": "client_credentials",
            "client_id": self._client_id,
            "client_secret": self._client_secret,
            "scope": SCOPE,
        }
        async with httpx.AsyncClient(transport=self._transport, timeout=30) as client:
            response = await client.post(self._url, data=form)
        if response.status_code != 200:
            # Never echo the body: some identity servers repeat the request in their errors.
            raise ConfigError(f"Foundry refused the client credentials (HTTP {response.status_code}).")
        body = response.json()
        self._token = body["access_token"]
        self._expires_at = time.time() + int(body.get("expires_in", 3600))

    async def access_token(self, *, force_refresh: bool = False):
        """Token provider in the shape the Anthropic SDK expects."""
        from anthropic import AccessToken

        if force_refresh:
            self._expires_at = 0.0
        # expires_at=0: this class caches, so the SDK asks again before every request.
        return AccessToken(token=await self.get(), expires_at=0)


def make_client(model: str, foundry_url: str, api: str, token: FoundryToken, timeout: int):
    if api == "anthropic":
        try:
            from agent_framework.anthropic import AnthropicClient
            from anthropic import AsyncAnthropic
        except ImportError as exc:
            raise ConfigError("Install the extra: pip install -e '.[anthropic]'") from exc
        sdk = AsyncAnthropic(
            credentials=token.access_token, base_url=proxy_base_url(foundry_url, api), timeout=timeout
        )
        return AnthropicClient(model=model, anthropic_client=sdk)

    from agent_framework.openai import OpenAIChatCompletionClient
    from openai import AsyncOpenAI

    sdk = AsyncOpenAI(api_key=token.get, base_url=proxy_base_url(foundry_url, api), timeout=timeout)
    return OpenAIChatCompletionClient(model=model, async_client=sdk)


class UserCheck:
    """Checks that a developer's Foundry token is valid and says whose it is, with a short cache.

    The token itself is never stored: only a hash, the user name and when to check again.
    """

    CACHE_SECONDS = 300

    def __init__(self, foundry_url: str, path: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._url = foundry_url.rstrip("/") + path if path else ""
        self._transport = transport
        self._cache: dict[str, tuple[str, float]] = {}

    async def user(self, token: str) -> str | None:
        """The user name, or None if Foundry rejects the token."""
        if not self._url:
            return "foundry-user"  # checking disabled (only allowed on localhost)
        key = hashlib.sha256(token.encode()).hexdigest()
        now = time.time()
        cached = self._cache.get(key)
        if cached and cached[1] > now:
            return cached[0]
        async with httpx.AsyncClient(transport=self._transport, timeout=30) as client:
            response = await client.get(self._url, headers={"Authorization": f"Bearer {token}"})
        if response.status_code in (401, 403):
            return None
        response.raise_for_status()
        body = response.json()
        name = str(body.get("username") or body.get("id") or "foundry-user")
        if len(self._cache) > 1000:
            self._cache = {k: v for k, v in self._cache.items() if v[1] > now}
        self._cache[key] = (name, now + self.CACHE_SECONDS)
        return name

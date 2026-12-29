"""A model that runs on the company's own machines, behind any server with the OpenAI API.

vLLM (http://<host>:8000/v1), LM Studio (http://<host>:1234/v1), llama.cpp (http://<host>:8080/v1) and
Ollama (http://<host>:11434/v1) all have it. Nothing leaves the network.
"""

from __future__ import annotations

from agent_framework.openai import OpenAIChatCompletionClient
from openai import AsyncOpenAI

from devfactory.agents import ClientFactory, client_per_model
from devfactory.backends.watched import NamedClient
from devfactory.config import Settings


def create(settings: Settings) -> ClientFactory:
    local = settings.local
    local.check()
    sdk = _connect(local.url, local.api_key, settings)
    return client_per_model(local.models, lambda model: OpenAIChatCompletionClient(model=model, async_client=sdk))


def create_reserve(settings: Settings) -> NamedClient | None:
    """Another model of the same server or, better, of another machine."""
    local = settings.local
    if not local.reserve_model:
        return None
    sdk = _connect(local.reserve_url, local.reserve_api_key, settings)
    return NamedClient(local.reserve_model, OpenAIChatCompletionClient(model=local.reserve_model, async_client=sdk))


def _connect(url: str, api_key: str, settings: Settings) -> AsyncOpenAI:
    return AsyncOpenAI(
        base_url=url,
        api_key=api_key or "not-needed",  # the SDK insists on one
        timeout=settings.request_timeout_seconds,  # local models can take minutes per answer
    )

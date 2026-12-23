"""A model that runs on the company's own machines, behind any server with the OpenAI API.

Ollama (http://<host>:11434/v1), vLLM (http://<host>:8000/v1), LM Studio (http://<host>:1234/v1) and
llama.cpp (http://<host>:8080/v1) all have it. Nothing leaves the network.
"""

from __future__ import annotations

from agent_framework.openai import OpenAIChatCompletionClient
from openai import AsyncOpenAI

from devfactory.agents import ClientFactory, client_per_model
from devfactory.config import Settings


def create(settings: Settings) -> ClientFactory:
    local = settings.local
    local.check()
    sdk = AsyncOpenAI(
        base_url=local.url,
        api_key=local.api_key or "not-needed",  # the SDK insists on one
        timeout=settings.request_timeout_seconds,  # local models can take minutes per answer
    )
    return client_per_model(local.models, lambda model: OpenAIChatCompletionClient(model=model, async_client=sdk))

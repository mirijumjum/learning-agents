"""Model providers and the agents. This is the only provider-specific code."""

from __future__ import annotations

import logging
import os
from collections.abc import Callable
from importlib import resources

from agent_framework import Agent, SupportsChatGetResponse

from devfactory.config import ConfigError, Settings

log = logging.getLogger("devfactory")

# role -> tier. "strong" writes things that must be correct, "fast" writes prose.
ROLES = {
    "analyst": "strong",
    "coder": "strong",
    "unit_tester": "strong",
    "integration_tester": "strong",
    "e2e_tester": "strong",
    "user_docs": "fast",
    "tech_docs": "fast",
    "translator": "fast",
}

ClientFactory = Callable[[str], SupportsChatGetResponse]


def make_client_factory(settings: Settings) -> ClientFactory:
    """Return role -> chat client, sharing one client per tier."""
    if settings.provider == "mock":
        from devfactory.mock import MockClient

        return MockClient

    if not settings.model_strong:
        raise ConfigError("Set DEVFACTORY_MODEL_STRONG (and optionally DEVFACTORY_MODEL_FAST).")
    models = {"strong": settings.model_strong, "fast": settings.model_fast or settings.model_strong}
    clients = {model: _client(settings, model) for model in set(models.values())}
    return lambda role: clients[models[ROLES[role]]]


def _require_env(*names: str) -> None:
    missing = [n for n in names if not os.environ.get(n)]
    if missing:
        raise ConfigError(f"Missing environment variable(s): {', '.join(missing)}")


def _client(settings: Settings, model: str) -> SupportsChatGetResponse:
    if settings.provider == "anthropic":
        try:
            from agent_framework.anthropic import AnthropicClient
        except ImportError as exc:
            raise ConfigError("Install the extra: pip install -e '.[anthropic]'") from exc
        _require_env("ANTHROPIC_API_KEY")
        return AnthropicClient(model=model)

    from agent_framework.openai import OpenAIChatCompletionClient
    from openai import AsyncOpenAI

    if settings.provider == "ollama":
        # Local models can take minutes per answer, hence the long timeout.
        return OpenAIChatCompletionClient(
            model=model,
            async_client=AsyncOpenAI(
                base_url=settings.ollama_url, api_key="ollama", timeout=settings.request_timeout_seconds
            ),
        )
    if settings.provider == "openai":
        _require_env("OPENAI_API_KEY")
        return OpenAIChatCompletionClient(model=model, api_key=os.environ["OPENAI_API_KEY"])
    _require_env("AZURE_OPENAI_ENDPOINT", "AZURE_OPENAI_API_KEY")
    return OpenAIChatCompletionClient(
        model=model,
        azure_endpoint=os.environ["AZURE_OPENAI_ENDPOINT"],
        api_key=os.environ["AZURE_OPENAI_API_KEY"],
    )


def load_instructions(role: str) -> str:
    return resources.files("devfactory").joinpath("instructions", f"{role}.md").read_text(encoding="utf-8")


class BudgetExceeded(RuntimeError):
    pass


class Meter:
    """Token ceiling per job: a runaway loop stops here, whatever the model says."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self.used = 0

    def check(self) -> None:
        if self.used >= self.limit:
            raise BudgetExceeded(f"Token budget exhausted ({self.used} of {self.limit}).")


class Team:
    """The agents of one job, plus the shared meter."""

    def __init__(self, settings: Settings, client_factory: ClientFactory, meter: Meter) -> None:
        self.meter = meter
        options: dict[str, object] = {"max_tokens": settings.max_output_tokens}
        if settings.reasoning_effort:
            options["reasoning_effort"] = settings.reasoning_effort
        self._agents = {
            role: Agent(client_factory(role), load_instructions(role), name=role, default_options=options)
            for role in ROLES
        }

    async def ask(self, role: str, prompt: str) -> str:
        self.meter.check()
        response = await self._agents[role].run(prompt)
        usage = response.usage_details or {}
        total = usage.get("total_token_count") or (
            (usage.get("input_token_count") or 0) + (usage.get("output_token_count") or 0)
        )
        # Some local servers report no usage: estimate so the ceiling still works.
        self.meter.used += total or (len(prompt) + len(response.text)) // 4
        log.info("%s answered (%s tokens used so far)", role, self.meter.used)
        return response.text

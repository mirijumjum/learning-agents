"""Model providers and the agents. This is the only provider-specific code."""

from __future__ import annotations

import logging
import os
from collections.abc import AsyncIterator, Callable
from importlib import resources

from agent_framework import Agent, SupportsChatGetResponse

from devfactory.config import ConfigError, Settings, secure_url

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

# The IDE assistant (devfactory.assist): one agent per request, outside the workflow.
ASSIST_ROLES = {
    "assist_ask": "strong",
    "assist_propose": "strong",
    "assist_review": "strong",
}
TIERS = {**ROLES, **ASSIST_ROLES}

ClientFactory = Callable[[str], SupportsChatGetResponse]


def make_client_factory(settings: Settings, user_token: str | None = None) -> ClientFactory:
    """Return role -> chat client, sharing one client per tier.

    With `user_token` (a developer's Foundry token) the clients are new and only serve that user:
    sharing them between users could mix up whose token goes with which request.
    """
    if settings.provider == "mock":
        from devfactory.mock import MockClient

        return MockClient

    if not settings.model_strong:
        raise ConfigError("Set DEVFACTORY_MODEL_STRONG (and optionally DEVFACTORY_MODEL_FAST).")
    models = {"strong": settings.model_strong, "fast": settings.model_fast or settings.model_strong}
    if settings.provider == "foundry":
        from devfactory import foundry

        if not secure_url(settings.foundry_url):
            raise ConfigError("Set DEVFACTORY_FOUNDRY_URL to your Foundry address, starting with https://")
        if user_token:
            token = foundry.FoundryToken(settings.foundry_url, token=user_token)
        else:
            token = foundry.FoundryToken.from_env(settings.foundry_url)
        clients = {
            model: foundry.make_client(
                model, settings.foundry_url, settings.foundry_api, token, settings.request_timeout_seconds
            )
            for model in set(models.values())
        }
        return lambda role: clients[models[TIERS[role]]]
    if user_token:
        raise ConfigError("Only the foundry provider uses the developer's own token.")
    clients = {model: _client(settings, model) for model in set(models.values())}
    return lambda role: clients[models[TIERS[role]]]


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

    if settings.provider == "vllm":
        # Our own GPU can take minutes per answer, hence the long timeout. Without --api-key vLLM accepts any key.
        return OpenAIChatCompletionClient(
            model=model,
            async_client=AsyncOpenAI(
                base_url=settings.vllm_url,
                api_key=os.environ.get("VLLM_API_KEY", "").strip() or "EMPTY",
                timeout=settings.request_timeout_seconds,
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
        self._agents = {role: make_agent(settings, client_factory, role) for role in ROLES}

    async def ask(self, role: str, prompt: str) -> str:
        text = await ask_agent(self._agents[role], prompt, self.meter)
        log.info("%s answered (%s tokens used so far)", role, self.meter.used)
        return text


def agent_options(settings: Settings) -> dict[str, object]:
    options: dict[str, object] = {}
    if settings.max_output_tokens > 0:
        options["max_tokens"] = settings.max_output_tokens
    if settings.reasoning_effort:
        options["reasoning_effort"] = settings.reasoning_effort
    return options


def make_agent(settings: Settings, client_factory: ClientFactory, role: str) -> Agent:
    return Agent(client_factory(role), load_instructions(role), name=role, default_options=agent_options(settings))


async def ask_agent(agent: Agent, prompt: str, meter: Meter) -> str:
    """One call to an agent, counted against the meter."""
    meter.check()
    response = await agent.run(prompt)
    usage = response.usage_details or {}
    total = usage.get("total_token_count") or (
        (usage.get("input_token_count") or 0) + (usage.get("output_token_count") or 0)
    )
    # Some local servers report no usage: estimate so the ceiling still works.
    meter.used += total or (len(prompt) + len(response.text)) // 4
    return response.text


async def stream_agent(agent: Agent, prompt: str, meter: Meter) -> AsyncIterator[str]:
    """Like ask_agent, but yields the answer as the model writes it."""
    meter.check()
    stream = agent.run(prompt, stream=True)
    parts: list[str] = []
    async for update in stream:
        if update.text:
            parts.append(update.text)
            yield update.text
    response = await stream.get_final_response()
    usage = response.usage_details or {}
    total = usage.get("total_token_count") or (
        (usage.get("input_token_count") or 0) + (usage.get("output_token_count") or 0)
    )
    meter.used += total or (len(prompt) + len("".join(parts))) // 4

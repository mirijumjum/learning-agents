"""The agents: which model tier each role uses, its instructions, and calls counted against a token ceiling."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Callable
from importlib import resources

from agent_framework import Agent, AgentResponse, SupportsChatGetResponse

from devfactory.config import ModelNames, Settings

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

# role -> chat client. Each model backend (devfactory.backends) makes one.
ClientFactory = Callable[[str], SupportsChatGetResponse]


def client_per_model(models: ModelNames, create: Callable[[str], SupportsChatGetResponse]) -> ClientFactory:
    """A factory that gives each role the client of its tier's model, sharing one client per model."""
    clients = {model: create(model) for model in {models.strong, models.fast}}
    return lambda role: clients[getattr(models, TIERS[role])]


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

    def add(self, response: AgentResponse, prompt: str, answer: str) -> None:
        usage = response.usage_details or {}
        total = usage.get("total_token_count") or (
            (usage.get("input_token_count") or 0) + (usage.get("output_token_count") or 0)
        )
        # Some local servers report no usage: estimate so the ceiling still works.
        self.used += total or (len(prompt) + len(answer)) // 4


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
    options: dict[str, object] = {"max_tokens": settings.max_output_tokens}
    if settings.reasoning_effort:
        options["reasoning_effort"] = settings.reasoning_effort
    return options


def make_agent(settings: Settings, client_factory: ClientFactory, role: str) -> Agent:
    return Agent(client_factory(role), load_instructions(role), name=role, default_options=agent_options(settings))


async def ask_agent(agent: Agent, prompt: str, meter: Meter) -> str:
    """One call to an agent, counted against the meter."""
    meter.check()
    response = await agent.run(prompt)
    meter.add(response, prompt, response.text)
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
    meter.add(response, prompt, "".join(parts))

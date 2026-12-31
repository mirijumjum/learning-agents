"""The agents: which model tier each role uses, its instructions, and calls counted against a token ceiling."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Callable, Sequence
from importlib import resources

from agent_framework import Agent, AgentResponse, FunctionTool, Message, SupportsChatGetResponse

from devfactory.config import ModelNames, Settings
from devfactory.files import AssistError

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
    "assist_agent": "strong",
    "assist_summary": "strong",  # what it leaves out, the agent forgets
    # The project guide: many readings of plain notes, then one page that has to make sense of them all.
    "assist_guide_area": "fast",
    "assist_guide_overview": "strong",
    "assist_complete": "fast",  # while the developer types: it has to be quick
    "assist_next_edit": "fast",
    "teams_chat": "strong",  # the bot of Teams (devfactory.teams)
    "assist_document": "strong",  # it has to choose the right columns and sums (devfactory.documents)
}
TIERS = {**ROLES, **ASSIST_ROLES}

# (role, tier) -> chat client. The tier may be left out: each role has its own. Each model backend (devfactory.backends) makes one.
ClientFactory = Callable[..., SupportsChatGetResponse]


def client_per_model(models: ModelNames, create: Callable[[str], SupportsChatGetResponse]) -> ClientFactory:
    """A factory that gives each role the client of its tier's model, sharing one client per model."""
    clients = {model: create(model) for model in {models.strong, models.fast}}
    return lambda role, tier=None: clients[getattr(models, tier or TIERS[role])]


def parse_tier(body: dict) -> str | None:
    """The model the developer chose for a request: "strong" or "fast". None: the one of the role."""
    tier = body.get("model")
    if tier is not None and tier not in ("strong", "fast"):
        raise AssistError("'model' must be \"strong\" or \"fast\".")
    return tier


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

    def add(self, response: AgentResponse, prompt: str | Sequence[Message], answer: str) -> None:
        usage = response.usage_details or {}
        total = usage.get("total_token_count") or (
            (usage.get("input_token_count") or 0) + (usage.get("output_token_count") or 0)
        )
        if total:
            self.used += total
        else:  # some local servers report no usage: estimate so the ceiling still works
            self.estimate(prompt, answer)

    def estimate(self, prompt: str | Sequence[Message], answer: str) -> None:
        self.used += (_length(prompt) + len(answer)) // 4


def _length(prompt: str | Sequence[Message]) -> int:
    if isinstance(prompt, str):
        return len(prompt)
    parts = (content for message in prompt for content in message.contents)
    return sum(len(str(part.text or part.result or part.arguments or "")) for part in parts)


class Team:
    """The agents of one job, plus the shared meter."""

    def __init__(self, settings: Settings, client_factory: ClientFactory, meter: Meter) -> None:
        self.meter = meter
        self._agents = {role: make_agent(settings, client_factory, role) for role in ROLES}

    async def ask(self, role: str, prompt: str) -> str:
        text = await ask_agent(self._agents[role], prompt, self.meter)
        log.info("%s answered (%s tokens used so far)", role, self.meter.used)
        return text


def agent_options(settings: Settings, max_tokens: int | None = None) -> dict[str, object]:
    options: dict[str, object] = {"max_tokens": min(max_tokens or settings.max_output_tokens, settings.max_output_tokens)}
    if settings.reasoning_effort:
        options["reasoning_effort"] = settings.reasoning_effort
    return options


def make_agent(
    settings: Settings,
    client_factory: ClientFactory,
    role: str,
    tools: Sequence[FunctionTool] = (),
    last: bool = False,
    max_tokens: int | None = None,
    tier: str | None = None,
) -> Agent:
    """The agent of a role. With `tools` it may ask the IDE for them, unless it is its `last` chance to answer."""
    instructions, options = load_instructions(role), agent_options(settings, max_tokens)
    if tools:
        if role != "assist_agent":  # its own instructions already say how to use them
            instructions += "\n" + load_instructions("assist_tools")
        options["tool_choice"] = "none" if last else "auto"
    return Agent(client_factory(role, tier), instructions, name=role, default_options=options, tools=list(tools) or None)


async def run_agent(agent: Agent, prompt: str | Sequence[Message], meter: Meter) -> AgentResponse:
    """One call to an agent, counted against the meter."""
    meter.check()
    response = await agent.run(prompt)
    meter.add(response, prompt, response.text)
    return response


async def ask_agent(agent: Agent, prompt: str, meter: Meter) -> str:
    return (await run_agent(agent, prompt, meter)).text


async def stream_agent(
    agent: Agent, prompt: str | Sequence[Message], meter: Meter, ended: Callable[[AgentResponse], None]
) -> AsyncIterator[str]:
    """Yields the answer as the model writes it, and gives the whole response to `ended`."""
    meter.check()
    stream = agent.run(prompt, stream=True)
    parts: list[str] = []
    response = None
    try:
        async for update in stream:
            if update.text:
                parts.append(update.text)
                yield update.text
        response = await stream.get_final_response()
    finally:
        if response is None and parts:  # cancelled or cut off half way: what it wrote was used all the same
            meter.estimate(prompt, "".join(parts))
    meter.add(response, prompt, "".join(parts))
    ended(response)

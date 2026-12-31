"""A model that may ask for tools."""

from __future__ import annotations

import json
import logging
from agent_framework import AgentResponse
from collections.abc import AsyncIterator

from devfactory.agents import TIERS, ClientFactory, Meter, make_agent, run_agent, stream_agent
from devfactory.config import Settings
from devfactory.errors import causes_of
from devfactory.files import AssistError
from devfactory.tools.steps import MAX_CALLS_PER_STEP, Call, ToolUse

log = logging.getLogger("devfactory")
NO_AGENT = "The agent mode needs a model that can use tools, and this server's cannot, or has them switched off."


def calls_in(response: AgentResponse) -> list[Call]:
    """The tools the model asks for in this answer."""
    calls: list[Call] = []
    for message in response.messages:
        for content in message.contents:
            if content.type != "function_call" or len(calls) == MAX_CALLS_PER_STEP:
                continue
            # Some local servers give no id, or repeat it.
            taken = {call.id for call in calls}
            call_id = content.call_id if content.call_id and content.call_id not in taken else f"call_{len(calls) + 1}"
            calls.append(Call(call_id, content.name or "", _arguments(content.arguments)))
    return calls


def _arguments(raw: object) -> dict[str, object]:
    """Small models sometimes write broken JSON: the IDE then tells them which argument is missing."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "{}")
        except ValueError:
            return {}
    return dict(raw) if isinstance(raw, dict) else {}


class ToolAgent:
    """An assistant that may ask for tools. If its model does not take them, it answers without, from then on."""

    _refused: set[tuple[str, ...]] = set()  # the models that do not take tools, found out by asking

    def __init__(self, settings: Settings, factory: ClientFactory, role: str, use: ToolUse, meter: Meter, tier: str | None = None) -> None:
        self.meter = meter
        self.calls: list[Call] = []  # what it asked for, once it has answered
        self._make = lambda tools: make_agent(settings, factory, role, tools, use.last, tier=tier)
        self._needs_tools = role == "assist_agent"
        self._model = (settings.mode, settings.local.url, settings.palantir.url, getattr(settings.models, tier or TIERS[role]))
        refused = self._model in self._refused
        if self._needs_tools and (refused or not use.tools):
            raise AssistError(NO_AGENT)
        self._use = ToolUse() if refused else use

    @property
    def takes_tools(self) -> bool:
        return bool(self._use.tools)

    async def ask(self, prompt: str) -> str:
        try:
            response = await run_agent(self._make(self._use.tools), self._use.messages(prompt), self.meter)
        except Exception as exc:
            self._drop_tools_or_raise(exc)
            response = await run_agent(self._make(()), prompt, self.meter)
        self.calls = self._calls(response)
        return response.text

    async def stream(self, prompt: str) -> AsyncIterator[str]:
        started = False
        try:
            async for text in stream_agent(self._make(self._use.tools), self._use.messages(prompt), self.meter, self._ended):
                started = True
                yield text
            return
        except Exception as exc:
            if started:
                raise
            self._drop_tools_or_raise(exc)
        async for text in stream_agent(self._make(()), prompt, self.meter, self._ended):
            yield text

    def _ended(self, response: AgentResponse) -> None:
        self.calls = self._calls(response)

    def _calls(self, response: AgentResponse) -> list[Call]:
        return calls_in(response) if self._use.tools and not self._use.last else []

    def _drop_tools_or_raise(self, exc: Exception) -> None:
        if not self._use.tools or self._use.steps or not _refuses_tools(exc):
            raise exc
        log.warning("model %s does not take tools: it will only see the files each request brings", self._model[-1])
        self._refused.add(self._model)
        if self._needs_tools:
            raise AssistError(NO_AGENT) from exc
        self._use = ToolUse()


def _refuses_tools(exc: Exception) -> bool:
    """Ollama: "does not support tools"; vLLM: "tool choice requires..."; llama.cpp: "tools param requires --jinja"."""
    return any(getattr(c, "status_code", None) in (400, 422, 500, 501) and "tool" in str(c).lower() for c in causes_of(exc))

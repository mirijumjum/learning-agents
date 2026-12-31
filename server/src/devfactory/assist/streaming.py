"""Answers that are shown as they are written."""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable

from devfactory.agents import ClientFactory, Meter, parse_tier
from devfactory.assist.prompts import question_prompt, task_prompt
from devfactory.config import Settings
from devfactory.tools import Call, ToolAgent, parse_tool_use


class ThinkFilter:
    """Removes <think>...</think> from text that arrives in pieces (a tag may be split between pieces)."""

    OPEN, CLOSE = "<think>", "</think>"

    def __init__(self) -> None:
        self._buffer = ""
        self._inside = False

    def feed(self, text: str) -> str:
        self._buffer += text
        out: list[str] = []
        while True:
            tag = self.CLOSE if self._inside else self.OPEN
            index = self._buffer.find(tag)
            if index >= 0:
                if not self._inside:
                    out.append(self._buffer[:index])
                self._buffer = self._buffer[index + len(tag):]
                self._inside = not self._inside
                continue
            # Keep what could be the start of a tag for the next piece.
            keep = next((n for n in range(min(len(tag) - 1, len(self._buffer)), 0, -1) if tag.startswith(self._buffer[-n:])), 0)
            ready, self._buffer = self._buffer[: len(self._buffer) - keep], self._buffer[len(self._buffer) - keep:]
            if not self._inside:
                out.append(ready)
            return "".join(out)

    def flush(self) -> str:
        rest, self._buffer = ("" if self._inside else self._buffer), ""
        return rest


class AskStream:
    """An answer written piece by piece. Built before anything is sent, so bad input is still a 400.

    The agent mode is the same with other instructions and more tools: the IDE does the work between the calls.
    """

    def __init__(self, settings: Settings, factory: ClientFactory, body: dict, *, agent: bool = False) -> None:
        role = "assist_agent" if agent else "assist_ask"
        self._prompt = task_prompt(settings, body) if agent else question_prompt(settings, body)
        self.meter = Meter(settings.max_tokens_per_job)
        self._agent = ToolAgent(settings, factory, role, parse_tool_use(body, settings, acting=agent), self.meter, parse_tier(body))

    @property
    def calls(self) -> list[Call]:
        """What the model wants to look at before answering, once the pieces end. If any, there is no answer yet."""
        return self._agent.calls

    async def pieces(self) -> AsyncIterator[str]:
        """The visible text, without <think> blocks and without leading blank space."""
        hidden = ThinkFilter()
        started = False
        async for delta in self._agent.stream(self._prompt):
            text = hidden.feed(delta)
            if not started:
                text = text.lstrip()
                started = bool(text)
            if text:
                yield text
        tail = hidden.flush()
        if tail and (started or tail.strip()):
            yield tail if started else tail.lstrip()


async def written(agent: ToolAgent, prompt: str, tell: Callable[[str], Awaitable[None]] | None) -> str:
    """The answer of an agent. Its visible text is given to `tell` as it is written, if somebody wants to see it."""
    if tell is None:
        return await agent.ask(prompt)
    hidden, parts = ThinkFilter(), []
    async for piece in agent.stream(prompt):
        parts.append(piece)
        if text := hidden.feed(piece):
            await tell(text)
    return "".join(parts)

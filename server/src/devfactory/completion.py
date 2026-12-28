"""Completes code while the developer types: a short, quick request to the "fast" model.

The IDE sends the code around the cursor and shows the answer in grey; nothing is changed until the developer
accepts it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent
from devfactory.assist import check_repo_path
from devfactory.config import Settings
from devfactory.files import AssistError

MAX_CODE_CHARS = 12_000  # of each side of the cursor
MAX_ANSWER_TOKENS = 400
MAX_LINES = 30

_THINK = re.compile(r"\A\s*<think>.*?(</think>\s*|\Z)", re.DOTALL)
_FENCE = re.compile(r"\A\s*```[^\n]*\n(.*?)(\n?```\s*)?\Z", re.DOTALL)


@dataclass
class Completion:
    text: str
    tokens: int = 0


def completion_prompt(path: str, before: str, after: str) -> str:
    return f"FILE: {path}\n\n=== BEFORE ===\n{before}\n=== AFTER ===\n{after}\n=== END ==="


def clean_completion(answer: str, before: str, after: str) -> str:
    """The text for the cursor, without what models tend to add: reasoning, fences and the code that is already there."""
    text = _THINK.sub("", answer)
    if fenced := _FENCE.match(text):
        text = fenced.group(1)
    line = before.rsplit("\n", 1)[-1].lstrip()
    if line and text.lstrip().startswith(line):
        text = text.lstrip()[len(line):]
    text = "\n".join(text.rstrip().split("\n")[:MAX_LINES])
    rest = after.split("\n", 1)[0].strip()
    if rest and text.endswith(rest):
        text = text[: -len(rest)]
    return text if text.strip() else ""


def _parse_code(body: dict, name: str) -> str:
    """As it is in the editor: the spaces and line breaks next to the cursor matter."""
    code = body.get(name, "")
    if not isinstance(code, str) or len(code) > MAX_CODE_CHARS:
        raise AssistError(f"'{name}' must be text of at most {MAX_CODE_CHARS} characters.")
    return code


async def complete(settings: Settings, factory: ClientFactory, body: dict, meter: Meter) -> Completion:
    path = check_repo_path(body.get("path"))
    before, after = _parse_code(body, "before"), _parse_code(body, "after")
    agent = make_agent(settings, factory, "assist_complete", max_tokens=MAX_ANSWER_TOKENS)
    answer = await ask_agent(agent, completion_prompt(path, before, after), meter)
    return Completion(clean_completion(answer, before, after), meter.used)

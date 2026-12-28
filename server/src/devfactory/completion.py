"""Completes code while the developer types: a short, quick request to the model made for it (devfactory.fill) or, if the
server has none, to the "fast" one.

The IDE sends the code around the cursor and shows the answer in grey; nothing is changed until the developer
accepts it.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent
from devfactory.assist import check_repo_path
from devfactory.config import Settings
from devfactory.files import AssistError
from devfactory.fill import FillModel, Snippet

MAX_CODE_CHARS = 12_000  # of each side of the cursor
MAX_SNIPPETS = 8  # of other files
MAX_SNIPPET_CHARS = 10_000  # all of them together
MAX_EDITS = 8
MAX_EDIT_CHARS = 6_000
MAX_ANSWER_TOKENS = 400
MAX_LINES = 30

_THINK = re.compile(r"\A\s*<think>.*?(</think>\s*|\Z)", re.DOTALL)
_FENCE = re.compile(r"\A\s*```[^\n]*\n(.*?)(\n?```\s*)?\Z", re.DOTALL)


@dataclass
class Completion:
    text: str
    tokens: int = 0


@dataclass(frozen=True)
class Edit:
    """Something the developer has just changed: the lines before and after."""

    path: str
    before: str
    after: str


def _parse_items(body: dict, name: str, fields: tuple[str, ...], most: int, max_chars: int) -> list[dict]:
    items = body.get(name) or []
    if not isinstance(items, list) or len(items) > most or not all(isinstance(i, dict) and all(isinstance(i.get(f), str) for f in fields) for i in items):
        raise AssistError(f"'{name}' must be a list of at most {most}, each with {', '.join(fields)}.")
    if sum(len(item[field]) for item in items for field in fields) > max_chars:
        raise AssistError(f"'{name}' may have {max_chars} characters at most.")
    return items


def parse_edits(body: dict) -> list[Edit]:
    """The latest edits of the developer, the oldest first."""
    items = _parse_items(body, "edits", ("path", "before", "after"), MAX_EDITS, MAX_EDIT_CHARS)
    return [Edit(check_repo_path(i["path"]), i["before"], i["after"]) for i in items]


def edits_text(edits: Sequence[Edit]) -> str:
    def marked(sign: str, text: str) -> str:
        return "".join(f"{sign}{line}\n" for line in text.split("\n")) if text else ""

    return "WHAT THE DEVELOPER HAS JUST CHANGED, the oldest first:\n" + "\n".join(
        f"--- {edit.path}\n{marked('-', edit.before)}{marked('+', edit.after)}" for edit in edits
    )


def completion_prompt(path: str, before: str, after: str, context: Sequence[Snippet] = (), edits: Sequence[Edit] = ()) -> str:
    others = "".join(f"=== OTHER FILE: {s.path} ===\n{s.text}\n\n" for s in context)
    recent = f"{edits_text(edits)}\n" if edits else ""
    return f"{others}{recent}FILE: {path}\n\n=== BEFORE ===\n{before}\n=== AFTER ===\n{after}\n=== END ==="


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


async def complete(settings: Settings, factory: ClientFactory, body: dict, meter: Meter, fill: FillModel | None = None) -> Completion:
    path = check_repo_path(body.get("path"))
    before, after = _parse_code(body, "before"), _parse_code(body, "after")
    context = [Snippet(check_repo_path(i["path"]), i["text"]) for i in _parse_items(body, "context", ("path", "text"), MAX_SNIPPETS, MAX_SNIPPET_CHARS)]
    edits = parse_edits(body)
    if fill is not None:
        answer, tokens = await fill.fill(path, before, after, context)
        meter.used += tokens
        return Completion(clean_completion(answer, before, after), meter.used)
    agent = make_agent(settings, factory, "assist_complete", max_tokens=MAX_ANSWER_TOKENS)
    answer = await ask_agent(agent, completion_prompt(path, before, after, context, edits), meter)
    return Completion(clean_completion(answer, before, after), meter.used)

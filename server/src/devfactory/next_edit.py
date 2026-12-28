"""Suggests the next edit: after some changes by the developer, the place of the same file that should change too.

The model answers with the lines as they are and as they should be. They are looked for in the file here, so a wrong
quote suggests nothing instead of breaking the code.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent
from devfactory.assist import check_repo_path
from devfactory.completion import Edit, edits_text, parse_edits
from devfactory.config import Settings
from devfactory.files import AssistError

MAX_TEXT_CHARS = 40_000
MAX_ANSWER_TOKENS = 700
MAX_LINES = 20

_ANSWER = re.compile(r"^=== OLD ===\n(.*?)\n=== NEW ===\n(.*?)\n?=== END ===", re.DOTALL | re.MULTILINE)


@dataclass
class NextEdit:
    """Lines [line, line + len(old)) of the text become `new`. Without `old`, there is nothing to suggest."""

    line: int = 0
    old: list[str] | None = None
    new: list[str] | None = None
    tokens: int = 0


def next_edit_prompt(path: str, text: str, line: int, edits: list[Edit]) -> str:
    return f"{edits_text(edits)}\n\nTHE DEVELOPER IS AT LINE {line + 1}\n\n=== FILE: {path} ===\n{text}\n=== END FILE ==="


def find_edit(answer: str, text: str, line: int, edits: list[Edit]) -> NextEdit:
    """The edit of an answer, reduced to the lines that change, at the first place after `line` (or else before it)."""
    found = _ANSWER.search(answer.replace("\r\n", "\n"))
    if not found:
        return NextEdit()
    old, new = found.group(1).split("\n"), found.group(2).split("\n") if found.group(2) else []
    lines = text.split("\n")
    places = [i for i in range(len(lines) - len(old) + 1) if lines[i : i + len(old)] == old]
    if not places or old == new or not any(o.strip() for o in old):
        return NextEdit()
    at = next((i for i in places if i >= line), places[0])
    while len(old) > 1 and new and old[0] == new[0]:
        old, new, at = old[1:], new[1:], at + 1
    while len(old) > 1 and new and old[-1] == new[-1]:
        old, new = old[:-1], new[:-1]
    if max(len(old), len(new)) > MAX_LINES or _undoes(old, new, edits):
        return NextEdit()
    return NextEdit(at, old, new)


def _undoes(old: list[str], new: list[str], edits: list[Edit]) -> bool:
    was, will_be = "\n".join(old).strip(), "\n".join(new).strip()
    return any(edit.after.strip() == was and edit.before.strip() == will_be for edit in edits)


async def suggest(settings: Settings, factory: ClientFactory, body: dict, meter: Meter) -> NextEdit:
    path, text, line = check_repo_path(body.get("path")), body.get("text"), body.get("line")
    if not isinstance(text, str) or len(text) > MAX_TEXT_CHARS:
        raise AssistError(f"'text' must be text of at most {MAX_TEXT_CHARS} characters.")
    if not isinstance(line, int) or isinstance(line, bool) or line < 0:
        raise AssistError("'line' must be a line number, from 0.")
    edits = parse_edits(body)
    if not edits:
        raise AssistError("'edits' must say what the developer has just changed.")
    text = text.replace("\r\n", "\n")
    agent = make_agent(settings, factory, "assist_next_edit", max_tokens=MAX_ANSWER_TOKENS)
    found = find_edit(await ask_agent(agent, next_edit_prompt(path, text, line, edits), meter), text, line, edits)
    found.tokens = meter.used
    return found

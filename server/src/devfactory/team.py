"""What the team shares: rules the models follow, and commands (/name) anyone can run from the chat.

Any developer adds them from their IDE. Each one can be changed by whoever wrote it, or by a manager. They live in
team.json, in the server's data folder.

A rule goes into the instructions of every request, for all projects or only for one. A command is a message written
once: the IDE replaces {input} with what the developer types after its name.
"""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

from devfactory.files import AssistError

KINDS = ("rule", "command")
MODES = ("ask", "agent", "edit", "tests", "fix", "refactor", "document")
MAX_ITEMS = 200
MAX_TEXT = 8_000
MAX_RULES_TEXT = 24_000  # all the rules of one request
NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")


@dataclass(frozen=True)
class Item:
    kind: str
    name: str
    text: str
    project: str = ""  # only for this project; "" for all
    mode: str = ""  # of a command: the mode it runs in
    author: str = ""
    updated: str = ""


class NotYours(Exception):
    def __init__(self, author: str) -> None:
        super().__init__(f"Only {author} or a manager can change it.")


class TeamLibrary:
    def __init__(self, data_dir: Path) -> None:
        self._file = data_dir / "team.json"
        data_dir.mkdir(parents=True, exist_ok=True)
        raw = json.loads(self._file.read_text(encoding="utf-8")) if self._file.exists() else []
        self._items = {(item["kind"], item["name"]): Item(**item) for item in raw}

    def all(self) -> list[Item]:
        return sorted(self._items.values(), key=lambda i: (i.kind, i.name))

    def save(self, kind: str, name: str, body: dict, user: str, *, manager: bool) -> Item:
        text, project, mode = (body.get(key, "") for key in ("text", "project", "mode"))
        if kind not in KINDS or not NAME.fullmatch(name):
            raise AssistError("The name must have up to 40 lowercase letters without accents, numbers and '-'.")
        if not isinstance(text, str) or not 0 < len(text.strip()) <= MAX_TEXT:
            raise AssistError(f"The text must have 1 to {MAX_TEXT} characters.")
        if not isinstance(project, str) or len(project) > 100:
            raise AssistError("'project' must be the name of a project, or empty for all of them.")
        if kind == "command" and mode not in MODES:
            raise AssistError(f"'mode' must be one of: {', '.join(MODES)}")
        before = self._items.get((kind, name))
        self._check_owner(before, user, manager)
        if before is not None and body.get("new") is True:
            raise AssistError(f"There is already one called {name!r}, by {before.author}.")
        if before is None and len(self._items) >= MAX_ITEMS:
            raise AssistError(f"There are already {MAX_ITEMS}: delete some first.")
        item = Item(
            kind, name, text.strip(), project.strip(), mode if kind == "command" else "",
            before.author if before else user, datetime.now(timezone.utc).isoformat(timespec="seconds"),
        )
        self._write({**self._items, (kind, name): item})
        return item

    def delete(self, kind: str, name: str, user: str, *, manager: bool) -> bool:
        before = self._items.get((kind, name))
        if before is None:
            return False
        self._check_owner(before, user, manager)
        self._write({key: item for key, item in self._items.items() if key != (kind, name)})
        return True

    def rules_for(self, project: str) -> str:
        """The rules of a project, for the instructions. Those of the project first: they are the ones kept if too long."""
        rules = [i for i in self.all() if i.kind == "rule" and i.project.lower() in ("", project.lower())]
        lines, room = [], MAX_RULES_TEXT
        for rule in sorted(rules, key=lambda r: not r.project):
            line = f"- {rule.name}: {rule.text}"
            if len(line) <= room:
                lines.append(line)
                room -= len(line)
        return "\n".join(lines)

    @staticmethod
    def _check_owner(item: Item | None, user: str, manager: bool) -> None:
        if item is not None and item.author != user and not manager:
            raise NotYours(item.author)

    def _write(self, items: dict[tuple[str, str], Item]) -> None:
        temporary = self._file.with_suffix(".tmp")
        temporary.write_text(json.dumps([asdict(i) for i in items.values()], indent=2, ensure_ascii=False), encoding="utf-8")
        temporary.replace(self._file)
        self._items = items

"""What a request brings, checked."""

from __future__ import annotations

import re

from devfactory.assist.models import Selection, SourceFile
from devfactory.config import Settings
from devfactory.files import AssistError

MAX_FILES = 60
MAX_HISTORY = 10
MAX_GUIDE_CHARS = 60_000
RULES = "_rules"  # where the server puts the team's rules in the body of a request
_BAD_CHARS = re.compile(r'[\x00-\x1f<>:"|?*]')


def check_repo_path(path: object) -> str:
    """A relative path inside the project: no '..', no drive or root, no .git, no odd characters.

    Spaces and non-ASCII letters are allowed: Visual Studio projects often have them.
    """
    if not isinstance(path, str):
        raise AssistError("Every path must be text.")
    candidate = path.strip().replace("\\", "/")
    parts = candidate.split("/")
    if (
        not candidate
        or candidate.startswith("/")
        or _BAD_CHARS.search(candidate)
        or any(part in ("", ".", "..") or part != part.strip() or part.endswith(".") for part in parts)
        or any(part.lower() == ".git" for part in parts)
    ):
        raise AssistError(f"Path {path!r} is not allowed: use a relative path inside the project.")
    return "/".join(parts)


def parse_text(body: dict, name: str, *, required: bool = True, limit: int = 20_000) -> str:
    value = body.get(name, "")
    if not isinstance(value, str):
        raise AssistError(f"'{name}' must be text.")
    value = value.strip()
    if required and not value:
        raise AssistError(f"'{name}' is required.")
    if len(value) > limit:
        raise AssistError(f"'{name}' is longer than {limit} characters.")
    return value


def parse_files(body: dict, settings: Settings, *, required: bool, name: str = "files") -> list[SourceFile]:
    items = body.get(name, [])
    if not isinstance(items, list) or len(items) > MAX_FILES:
        raise AssistError(f"'{name}' must be a list of at most {MAX_FILES} files.")
    files: list[SourceFile] = []
    seen: set[str] = set()
    total = 0
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("content"), str):
            raise AssistError('Every file must look like {"path": "...", "content": "..."}.')
        path = check_repo_path(item.get("path"))
        if path.lower() in seen:
            raise AssistError(f"File {path!r} is repeated.")
        seen.add(path.lower())
        content = item["content"].replace("\r\n", "\n")
        total += len(content)
        files.append(SourceFile(path, content))
    if total > settings.max_context_chars:
        raise AssistError(f"The files add up to {total} characters; the limit is {settings.max_context_chars}.")
    if required and not files:
        raise AssistError("Send at least one file.")
    return files


def parse_selection(body: dict) -> Selection | None:
    raw = body.get("selection")
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise AssistError("'selection' must be an object.")
    start, end = raw.get("start_line", 0), raw.get("end_line", 0)
    if not isinstance(start, int) or not isinstance(end, int):
        raise AssistError("'start_line' and 'end_line' must be numbers.")
    return Selection(check_repo_path(raw.get("path")), parse_text(raw, "text", limit=100_000), start, end)


def parse_history(body: dict) -> list[dict[str, str]]:
    raw = body.get("history", [])
    if not isinstance(raw, list) or len(raw) > MAX_HISTORY:
        raise AssistError(f"'history' must be a list of at most {MAX_HISTORY} earlier rounds.")
    rounds = []
    for item in raw:
        if not isinstance(item, dict):
            raise AssistError('Every round must look like {"instruction": "...", "summary": "..."}.')
        rounds.append({"instruction": parse_text(item, "instruction"), "summary": parse_text(item, "summary", required=False)})
    return rounds


def parse_guide(body: dict) -> str:
    """What the IDE knows about the whole project (devfactory.project_guide), if it has read it."""
    return parse_text(body, "guide", required=False, limit=MAX_GUIDE_CHARS)


def rules_of(body: dict) -> str:
    """The team's rules (devfactory.team). The server puts them in; what a request brings under this name is dropped."""
    return body.get(RULES, "")

"""What the model answers, read and checked."""

from __future__ import annotations

import ast
import difflib
import re
import warnings

from patolink.assist.models import Change, Finding, Proposal, Review, SourceFile
from patolink.assist.requests import check_repo_path
from patolink.errors import AssistError, BadAnswer

# What a proposal is made of. What is inside a block is code, even if it looks like another block.
_BLOCK = re.compile(
    r"^=== FILE: *(?P<file>.+?) *===[ \t]*\n(?P<body>.*?)^=== END FILE ===[ \t]*$"
    r"|^=== EDIT: *(?P<edit>.+?) *===[ \t]*\n(?P<body_edit>.*?)^=== END EDIT ===[ \t]*$"
    r"|^=== DELETE: *(?P<delete>.+?) *===[ \t]*$",
    re.DOTALL | re.MULTILINE,
)
_OPENING = re.compile(r"^=== (?:FILE|EDIT):", re.MULTILINE)
_EDIT = re.compile(r"^=== OLD ===[ \t]*\n(.*?)^=== NEW ===[ \t]*\n(.*?)(?=^=== OLD ===[ \t]*$|\Z)", re.DOTALL | re.MULTILINE)
_THINK = re.compile(r"<think>.*?</think>", re.DOTALL)
_FENCE = re.compile(r"\A\s*```[\w+#.-]*[ \t]*\n(.*?)\n?```\s*\Z", re.DOTALL)
_WHOLE_FENCE = re.compile(r"\A```[\w+-]*[ \t]*\n(.*?)\n?```\s*\Z", re.DOTALL)
_FINDING = re.compile(r"^FINDING: *(.+?):(\d+) *\| *(error|warning|info) *\| *(.+?) *$", re.MULTILINE | re.IGNORECASE)


def clean_text(answer: str) -> str:
    """The answer without the model's reasoning."""
    return _THINK.sub("", answer).strip()


def clean_answer(answer: str) -> str:
    """The same, and without the code fence that wraps it all, if there is one."""
    text = clean_text(answer.replace("\r\n", "\n"))
    fenced = _WHOLE_FENCE.match(text)
    return fenced.group(1).strip() if fenced else text


def _clean_body(body: str) -> str:
    fenced = _FENCE.match(body)
    body = fenced.group(1) if fenced else body
    body = body.rstrip()
    return body + "\n" if body else ""


def unified_diff(path: str, before: str, after: str) -> str:
    return "".join(
        difflib.unified_diff(
            before.splitlines(keepends=True), after.splitlines(keepends=True), f"a/{path}", f"b/{path}"
        )
    )


def _find_lines(lines: list[str], wanted: list[str]) -> list[int]:
    """Where those lines are. Models often lose the spaces at the end of a line: they only count if nothing matches without."""
    def places(have: list[str], want: list[str]) -> list[int]:
        return [i for i in range(len(have) - len(want) + 1) if have[i : i + len(want)] == want]

    return places(lines, wanted) or places([line.rstrip() for line in lines], [line.rstrip() for line in wanted])


def apply_edits(path: str, content: str, edits: list[tuple[str, str]]) -> str:
    """The file with some of its lines replaced: (the lines as they are, as they should be).

    They are all looked for in the file as it was, and each one has to be in one place only. A wrong quote raises
    BadAnswer instead of changing something else.
    """
    lines = content.split("\n")
    found: list[tuple[int, int, list[str]]] = []
    for old, new in edits:
        wanted = old.split("\n")
        if not old.strip():
            raise BadAnswer(f"An OLD part of {path!r} is empty: quote the lines next to the change.")
        places = _find_lines(lines, wanted)
        if len(places) != 1:
            problem = "is not in the file" if not places else f"is in {len(places)} places of the file: quote more lines around it"
            raise BadAnswer(f"This OLD part of {path!r} {problem}:\n{old[:300]}")
        found.append((places[0], places[0] + len(wanted), new.split("\n") if new else []))
    found.sort(key=lambda edit: edit[0])
    if any(end > start for (_, end, _), (start, _, _) in zip(found, found[1:])):
        raise BadAnswer(f"Two edits of {path!r} change the same lines: join them.")
    for start, end, new_lines in reversed(found):
        lines[start:end] = new_lines
    return "\n".join(lines)


def _parse_edits(path: str, body: str) -> list[tuple[str, str]]:
    edits = _EDIT.findall(body)
    if not edits or _EDIT.sub("", body).strip():
        raise BadAnswer(f"The edits of {path!r} must be pairs of '=== OLD ===' and '=== NEW ==='.")
    return [(old.removesuffix("\n"), new.removesuffix("\n")) for old, new in edits]


def _written_files(blocks: list[re.Match[str]], originals: dict[str, SourceFile]) -> list[tuple[str, str]]:
    """The files that the blocks write, whole: (path, content).

    Small models write a block for each place they change, or the edit and then the whole file. All of it is one change.
    """
    written: dict[str, tuple[str, list[tuple[str, str]], list[str]]] = {}
    for block in blocks:
        try:
            path = check_repo_path((block["file"] or block["edit"]).strip().strip("`"))
        except AssistError as exc:
            raise BadAnswer(str(exc)) from exc
        _, edits, whole = written.setdefault(path.lower(), (path, [], []))
        if block["edit"]:
            edits += [edit for edit in _parse_edits(path, block["body_edit"]) if edit not in edits]
        else:
            whole.append(_clean_body(block["body"]))
    files = []
    for path, edits, whole in written.values():
        original = originals.get(path.lower())
        if len(whole) > 1:
            raise BadAnswer(f"File {path!r} appears twice in the answer.")
        if not whole and original is None:
            raise BadAnswer(f"Cannot edit {path!r}: it is not one of the files you received.")
        files.append((path, whole[0] if whole else apply_edits(path, original.content, edits)))
    return files


def _deleted_files(paths: list[str], originals: dict[str, SourceFile]) -> list[SourceFile]:
    deleted = []
    for path in paths:
        original = originals.get(path.strip().strip("`").replace("\\", "/").lower())
        if original is None:
            raise BadAnswer(f"Cannot delete {path!r}: it is not one of the files you received.")
        if original not in deleted:
            deleted.append(original)
    return deleted


def parse_proposal(answer: str, files: list[SourceFile]) -> Proposal:
    answer = _THINK.sub("", answer).replace("\r\n", "\n")
    blocks = list(_BLOCK.finditer(answer))
    outside = _BLOCK.sub("", answer)
    if _OPENING.search(outside) or any(_OPENING.search(block["body"] or block["body_edit"] or "") for block in blocks):
        raise BadAnswer("A file block is not closed with '=== END FILE ===' or '=== END EDIT ===' (the answer may be cut off).")
    summary = answer[: blocks[0].start()] if blocks else answer
    summary = re.sub(r"^SUMMARY:\s*", "", summary.strip(), flags=re.IGNORECASE).strip()

    originals = {f.path.lower(): f for f in files}
    changes: list[Change] = []
    written = _written_files([b for b in blocks if not b["delete"]], originals)
    for path, content in written:
        original = originals.get(path.lower())
        if original is None:
            changes.append(Change(path, "create", content, unified_diff(path, "", content)))
        elif content.rstrip("\n") != original.content.rstrip("\n"):
            # Keep the developer's spelling of the path (case) so the IDE finds the file.
            changes.append(Change(original.path, "modify", content, unified_diff(original.path, original.content, content)))
    kept = {path.lower() for path, _ in written}
    for original in _deleted_files([b["delete"] for b in blocks if b["delete"]], originals):
        if original.path.lower() not in kept:
            changes.append(Change(original.path, "delete", "", unified_diff(original.path, original.content, "")))
    if not changes and not summary:
        raise BadAnswer("The answer has neither a summary nor file blocks.")
    return Proposal(summary or "(no summary)", changes, same=bool(blocks) and not changes)


def _syntax_error(path: str, code: str) -> str:
    if not path.lower().endswith(".py"):
        return ""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            ast.parse(code)
    except (SyntaxError, ValueError, RecursionError, MemoryError) as exc:
        return f"{path}, line {getattr(exc, 'lineno', None) or '?'}: {getattr(exc, 'msg', exc)}"
    return ""


def broken_by(proposal: Proposal, files: list[SourceFile]) -> str:
    """The first syntax error that the changes put in a Python file that had none, or nothing."""
    before = {f.path: f.content for f in files}
    for change in proposal.changes:
        if change.action != "delete" and (error := _syntax_error(change.path, change.content)):
            if change.path not in before or not _syntax_error(change.path, before[change.path]):
                return error
    return ""


def parse_review(answer: str) -> Review:
    answer = _THINK.sub("", answer).replace("\r\n", "\n").strip()
    findings = []
    for path, line, severity, message in _FINDING.findall(answer):
        try:
            clean = check_repo_path(path.strip().strip("`"))
        except AssistError:
            continue  # a finding about a path we cannot point to is still in the summary text
        findings.append(Finding(clean, int(line), severity.lower(), message))
    summary = _FINDING.sub("", answer)
    summary = re.sub(r"^\s*SUMMARY:\s*", "", summary.strip(), flags=re.IGNORECASE).strip()
    return Review(summary or "(no summary)", findings)

"""The IDE assistant: answer a question, propose changes to files, review a diff.

Unlike a job, a request here is answered in the same HTTP call and nothing is written to disk:
the files arrive in the request, the proposal leaves in the response, and the developer decides in
the IDE what to apply.
"""

from __future__ import annotations

import ast
import difflib
import json
import re
import warnings
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field

from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent, parse_tier
from devfactory.config import Settings
from devfactory.files import AssistError, FileProtocolError
from devfactory.tools import Call, Step, ToolAgent, parse_steps, parse_tool_use

KINDS = {
    "edit": "Make the change the instruction describes.",
    "tests": "Write or extend automated tests for the code, with the test framework the project already uses. "
    "Do not change the code under test unless the instruction says so.",
    "fix": "Find and fix the bug or the compiler/test error described. Explain the cause in the summary.",
    "refactor": "Improve the structure without changing behaviour. Mention any risk in the summary.",
    "document": "Add or improve documentation comments and, if asked, documentation files. Do not change behaviour.",
}
# What a small model is told when the code it proposes is the one that is already there: it "fixes" what is right.
SAME_CODE = (
    "Your previous answer described a change, but the code in it is the same that the file already has, so it changes nothing. "
    "Read the code again, without taking for granted that something is wrong. If it already does what is asked, answer only with "
    "a SUMMARY, without blocks, that says so and what the code does now; you may name real improvements, if there are any. If "
    "something has to change, answer in the exact format, with a NEW part that is different from OLD."
)
JUST_ANSWER = (
    "Your previous answer had code, but it was the same that the file already has. The instruction is a question: answer it in "
    "words, in the SUMMARY and without blocks. Say what the code does well and name the specific improvements you would make, "
    "most useful first, each with its reason. Do not call wrong what is right."
)
NOTHING_NEW = (
    "The model proposed the same code that is already there, twice: there is probably nothing to fix in it. "
    "If something fails, say what you do, what you expect and what happens."
)
MAX_FILES = 60
# Not just "none": a small model takes that as the files not existing, and does not look for them.
NO_FILES = "(none sent with this message; the project has more: if you have tools, look there for what you need)"
MAX_HISTORY = 10
MAX_GUIDE_CHARS = 60_000
RULES = "_rules"  # where the server puts the team's rules in the body of a request

_BAD_CHARS = re.compile(r'[\x00-\x1f<>:"|?*]')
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
_FINDING = re.compile(r"^FINDING: *(.+?):(\d+) *\| *(error|warning|info) *\| *(.+?) *$", re.MULTILINE | re.IGNORECASE)


@dataclass
class SourceFile:
    path: str
    content: str


@dataclass
class Selection:
    path: str
    text: str
    start_line: int = 0
    end_line: int = 0


@dataclass
class Change:
    path: str
    action: str  # "modify" | "create" | "delete"
    content: str = ""
    diff: str = ""


@dataclass
class Proposal:
    summary: str
    changes: list[Change] = field(default_factory=list)
    tokens: int = 0
    calls: list[Call] = field(default_factory=list)  # not a proposal yet: the model wants to look at the project
    same: bool = False  # it has code, but all of it is what the files already have


@dataclass
class Finding:
    path: str
    line: int
    severity: str
    message: str


@dataclass
class Review:
    summary: str
    findings: list[Finding] = field(default_factory=list)
    tokens: int = 0


# --- Input validation ---------------------------------------------------------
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


# --- Prompts ------------------------------------------------------------------
def render_files(files: list[SourceFile]) -> str:
    blocks = []
    for f in files:
        content = f.content if f.content.endswith("\n") else f.content + "\n"
        blocks.append(f"=== FILE: {f.path} ===\n{content}=== END FILE ===")
    return "\n".join(blocks)


def _selection_text(selection: Selection | None) -> str:
    if selection is None:
        return ""
    where = f" (lines {selection.start_line}-{selection.end_line})" if selection.start_line else ""
    return f"SELECTED FRAGMENT in {selection.path}{where}:\n<<<\n{selection.text}\n>>>\n\n"


def _guide_text(guide: str, rules: str = "") -> str:
    """What is known beforehand: the team's rules and the notes about the project."""
    parts = [
        ("RULES OF THE TEAM (follow them, unless the developer asks for something else)", rules),
        ("PROJECT GUIDE (notes written earlier about the whole project)", guide),
    ]
    return "".join(f"{title}:\n<<<\n{text}\n>>>\n\n" for title, text in parts if text)


def _known_text(files: list[SourceFile], guide: str, rules: str, title: str) -> str:
    """What changes least goes first: model servers do not read again a beginning they have just read (prefix caching).

    So: the rules, the files, the notes chosen for this message and, at the end, what is asked.
    """
    return f"{_guide_text('', rules)}{title}:\n{render_files(files) or NO_FILES}\n\n{_guide_text(guide)}"


def ask_prompt(question: str, files: list[SourceFile], selection: Selection | None, guide: str = "", rules: str = "") -> str:
    return f"{_known_text(files, guide, rules, 'FILES')}{_selection_text(selection)}QUESTION:\n{question}"


def propose_prompt(
    instruction: str,
    kind: str,
    files: list[SourceFile],
    selection: Selection | None,
    history: list[dict[str, str]],
    guide: str = "",
    rules: str = "",
) -> str:
    earlier = ""
    if history:
        lines = [f"- Round {i}: {r['instruction']}" + (f" -> {r['summary']}" if r["summary"] else "")
                 for i, r in enumerate(history, 1)]
        earlier = "EARLIER ROUNDS (the files above are how the code is now, with what was changed in them; if a note does not agree with the files, the files are right):\n" + "\n".join(lines) + "\n\n"
    find = "" if files else "No files were sent: find them with your tools.\n\n"
    return (
        f"{_known_text(files, guide, rules, 'FILES YOU MAY CHANGE')}{find}{_selection_text(selection)}{earlier}"
        f"KIND OF CHANGE: {kind}. {KINDS[kind]}\n\nINSTRUCTION:\n{instruction}"
    )


def review_prompt(diff: str, files: list[SourceFile], request: str, rules: str = "") -> str:
    extra = _guide_text("", rules) + (f"REQUEST:\n{request}\n\n" if request else "")
    context = f"\n\nFULL FILES FOR CONTEXT:\n{render_files(files)}" if files else ""
    return f"{extra}DIFF:\n{diff}{context}"


# --- Answers ------------------------------------------------------------------
def clean_text(answer: str) -> str:
    """The answer without the model's reasoning."""
    return _THINK.sub("", answer).strip()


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
    FileProtocolError instead of changing something else.
    """
    lines = content.split("\n")
    found: list[tuple[int, int, list[str]]] = []
    for old, new in edits:
        wanted = old.split("\n")
        if not old.strip():
            raise FileProtocolError(f"An OLD part of {path!r} is empty: quote the lines next to the change.")
        places = _find_lines(lines, wanted)
        if len(places) != 1:
            problem = "is not in the file" if not places else f"is in {len(places)} places of the file: quote more lines around it"
            raise FileProtocolError(f"This OLD part of {path!r} {problem}:\n{old[:300]}")
        found.append((places[0], places[0] + len(wanted), new.split("\n") if new else []))
    found.sort(key=lambda edit: edit[0])
    if any(end > start for (_, end, _), (start, _, _) in zip(found, found[1:])):
        raise FileProtocolError(f"Two edits of {path!r} change the same lines: join them.")
    for start, end, new_lines in reversed(found):
        lines[start:end] = new_lines
    return "\n".join(lines)


def _parse_edits(path: str, body: str) -> list[tuple[str, str]]:
    edits = _EDIT.findall(body)
    if not edits or _EDIT.sub("", body).strip():
        raise FileProtocolError(f"The edits of {path!r} must be pairs of '=== OLD ===' and '=== NEW ==='.")
    return [(old.removesuffix("\n"), new.removesuffix("\n")) for old, new in edits]


def parse_proposal(answer: str, files: list[SourceFile]) -> Proposal:
    answer = _THINK.sub("", answer).replace("\r\n", "\n")
    blocks = list(_BLOCK.finditer(answer))
    outside = _BLOCK.sub("", answer)
    if _OPENING.search(outside) or any(_OPENING.search(block["body"] or block["body_edit"] or "") for block in blocks):
        raise FileProtocolError("A file block is not closed with '=== END FILE ===' or '=== END EDIT ===' (the answer may be cut off).")
    summary = answer[: blocks[0].start()] if blocks else answer
    summary = re.sub(r"^SUMMARY:\s*", "", summary.strip(), flags=re.IGNORECASE).strip()

    originals = {f.path.lower(): f for f in files}
    changes: list[Change] = []
    # Small models write a block for each place they change, or the edit and then the whole file. All of it is one change.
    written: dict[str, tuple[str, list[tuple[str, str]], list[str]]] = {}
    for block in (b for b in blocks if not b["delete"]):
        try:
            path = check_repo_path((block["file"] or block["edit"]).strip().strip("`"))
        except AssistError as exc:
            raise FileProtocolError(str(exc)) from exc
        _, edits, whole = written.setdefault(path.lower(), (path, [], []))
        if block["edit"]:
            edits += [edit for edit in _parse_edits(path, block["body_edit"]) if edit not in edits]
        else:
            whole.append(_clean_body(block["body"]))
    touched = set(written)
    for path, edits, whole in written.values():
        original = originals.get(path.lower())
        if len(whole) > 1:
            raise FileProtocolError(f"File {path!r} appears twice in the answer.")
        if whole:
            content = whole[0]
        elif original is None:
            raise FileProtocolError(f"Cannot edit {path!r}: it is not one of the files you received.")
        else:
            content = apply_edits(path, original.content, edits)
        if original is None:
            changes.append(Change(path, "create", content, unified_diff(path, "", content)))
        elif content.rstrip("\n") != original.content.rstrip("\n"):
            # Keep the developer's spelling of the path (case) so the IDE finds the file.
            changes.append(Change(original.path, "modify", content, unified_diff(original.path, original.content, content)))
    for raw_path in (b["delete"] for b in blocks if b["delete"]):
        original = originals.get(raw_path.strip().strip("`").replace("\\", "/").lower())
        if original is None:
            raise FileProtocolError(f"Cannot delete {raw_path!r}: it is not one of the files you received.")
        if original.path.lower() not in touched:
            touched.add(original.path.lower())
            changes.append(Change(original.path, "delete", "", unified_diff(original.path, original.content, "")))
    if not changes and not summary:
        raise FileProtocolError("The answer has neither a summary nor file blocks.")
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


# --- Running ------------------------------------------------------------------
def _parse_question(settings: Settings, body: dict) -> str:
    question = parse_text(body, "question")
    files = parse_files(body, settings, required=False)
    return ask_prompt(question, files, parse_selection(body), parse_guide(body), rules_of(body))


def _parse_task(settings: Settings, body: dict) -> str:
    task = parse_text(body, "question")
    files = parse_files(body, settings, required=False)
    environment = parse_text(body, "environment", required=False)
    return (
        f"TASK:\n{task}\n\nENVIRONMENT:\n{environment or '(unknown)'}\n\n{_guide_text(parse_guide(body), rules_of(body))}"
        f"{_selection_text(parse_selection(body))}FILES THE DEVELOPER SENT:\n{render_files(files) or NO_FILES}"
    )


async def ask(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> tuple[str, int]:
    prompt = _parse_question(settings, body)
    meter = meter or Meter(settings.max_tokens_per_job)
    answer = await ask_agent(make_agent(settings, factory, "assist_ask", tier=parse_tier(body)), prompt, meter)
    return clean_text(answer), meter.used


@dataclass
class Summary:
    text: str
    tokens: int = 0


def summary_prompt(task: str, steps: list[Step]) -> str:
    rounds = []
    for number, step in enumerate(steps, 1):
        lines = [f"--- Step {number} ---", *([step.text] if step.text else [])]
        lines += [f"{call.name}({json.dumps(call.arguments, ensure_ascii=False)})\n<<<\n{step.results[call.id]}\n>>>" for call in step.calls]
        rounds.append("\n".join(lines))
    return f"TASK:\n{task}\n\nWORK SO FAR:\n" + "\n\n".join(rounds)


async def summarize(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> Summary:
    """What the agent has found, decided and done in its first steps, so it can go on without them when they no longer fit."""
    task, steps = parse_text(body, "question"), parse_steps(body, settings)
    if not steps:
        raise AssistError("'steps' is required.")
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = make_agent(settings, factory, "assist_summary", tier=parse_tier(body))
    text = clean_text(await ask_agent(agent, summary_prompt(task, steps), meter))
    if not text:
        raise AssistError("The model wrote no summary.")
    return Summary(text, meter.used)


class AskStream:
    """An answer written piece by piece. Built before anything is sent, so bad input is still a 400.

    The agent mode is the same with other instructions and more tools: the IDE does the work between the calls.
    """

    def __init__(self, settings: Settings, factory: ClientFactory, body: dict, *, agent: bool = False) -> None:
        role = "assist_agent" if agent else "assist_ask"
        self._prompt = _parse_task(settings, body) if agent else _parse_question(settings, body)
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


async def _written(agent: ToolAgent, prompt: str, tell: Callable[[str], Awaitable[None]] | None) -> str:
    """The answer of an agent. Its visible text is given to `tell` as it is written, if somebody wants to see it."""
    if tell is None:
        return await agent.ask(prompt)
    hidden, parts = ThinkFilter(), []
    async for piece in agent.stream(prompt):
        parts.append(piece)
        if text := hidden.feed(piece):
            await tell(text)
    return "".join(parts)


async def propose(
    settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None, tell: Callable[[str | None], Awaitable[None]] | None = None
) -> Proposal:
    """`tell` gets the text as it is written, and None if it has to be written again."""
    instruction = parse_text(body, "instruction")
    kind = body.get("kind", "edit")
    if kind not in KINDS:
        raise AssistError(f"'kind' must be one of: {', '.join(KINDS)}")
    use = parse_tool_use(body, settings)
    files = parse_files(body, settings, required=not use.tools)
    # Files the model read whole with its tools: it may change them too.
    known = {f.path.lower() for f in files}
    opened = [f for f in parse_files(body, settings, required=False, name="opened") if f.path.lower() not in known]
    selection = parse_selection(body)
    history = parse_history(body)
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = ToolAgent(settings, factory, "assist_propose", use, meter, parse_tier(body))
    prompt = propose_prompt(instruction, kind, files, selection, history, parse_guide(body), rules_of(body))
    answer = await _written(agent, prompt, tell)
    if agent.calls:
        return Proposal(clean_text(answer), tokens=meter.used, calls=agent.calls)
    try:
        proposal = parse_proposal(answer, files + opened)
    except FileProtocolError as exc:
        # One retry with the reason: models sometimes cut a block or echo a forbidden path.
        retry = f"{prompt}\n\nYour previous answer could not be used: {exc}\nAnswer again in the exact format."
        if tell:
            await tell(None)
        answer = await _written(agent, retry, tell)
        if agent.calls:
            return Proposal(clean_text(answer), tokens=meter.used, calls=agent.calls)
        proposal = parse_proposal(answer, files + opened)
    if proposal.same:
        # What it said in earlier rounds is left out: a small model repeats it, right or wrong.
        asked = [{**r, "summary": ""} for r in history]
        again = propose_prompt(instruction, kind, files, selection, asked, parse_guide(body), rules_of(body))
        if tell:
            await tell(None)
        answer = await _written(agent, f"{again}\n\n{JUST_ANSWER if instruction.rstrip().endswith('?') else SAME_CODE}", tell)
        if agent.calls:
            return Proposal(clean_text(answer), tokens=meter.used, calls=agent.calls)
        proposal = parse_proposal(answer, files + opened)
        if proposal.same:
            proposal.summary = NOTHING_NEW  # not a fix that does not exist, that the next round would take for true
    if error := broken_by(proposal, files + opened):
        if tell:
            await tell(None)
        answer = await _written(agent, f"{prompt}\n\nWith your previous answer the code does not compile: {error}\nAnswer again, whole and in the exact format.", tell)
        if agent.calls:
            return Proposal(clean_text(answer), tokens=meter.used, calls=agent.calls)
        try:
            again = parse_proposal(answer, files + opened)
        except FileProtocolError:
            again = proposal
        if again.changes:
            proposal = again
        if error := broken_by(proposal, files + opened):
            proposal.summary += f"\n\n**Careful, this does not compile yet** ({error})."
    proposal.tokens = meter.used
    return proposal


async def review(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> Review:
    diff = parse_text(body, "diff", limit=settings.max_context_chars)
    request = parse_text(body, "request", required=False)
    files = parse_files(body, settings, required=False)
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = make_agent(settings, factory, "assist_review", tier=parse_tier(body))
    result = parse_review(await ask_agent(agent, review_prompt(diff, files, request, rules_of(body)), meter))
    result.tokens = meter.used
    return result

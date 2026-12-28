"""The tools a model can use while it works for a developer. They run in the IDE, never here.

The server only tells the model they exist. When the model wants one, its call goes back to the IDE as the
answer; the IDE runs it on the developer's machine (it decides what may be read) and sends the request again
with everything done so far in `steps`. So the server keeps nothing between calls, and has no access to the code.

    request   {..., "tools": ["read_file", ...], "steps": [{"text", "calls", "results"}, ...], "last": false}
    answer    {"calls": [{"id", "name", "arguments"}], ...}   or the final one

READING only look at the project: any assistant may have them. ACTING change a copy of the project, run commands or
talk to the developer: only the agent mode has them, and the IDE asks for permission. The IDE can also bring tools of its
own in `external` (MCP servers of the developer). To add one: describe it here, and run it in the IDE (VS Code:
src/projectTools.ts for READING, src/agentTools.ts for ACTING).
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

from agent_framework import AgentResponse, Content, FunctionTool, Message

from devfactory.agents import TIERS, ClientFactory, Meter, make_agent, run_agent, stream_agent
from devfactory.config import Settings
from devfactory.errors import causes_of
from devfactory.files import AssistError

log = logging.getLogger("devfactory")

NO_AGENT = "The agent mode needs a model that can use tools, and this server's cannot, or has them switched off."

MAX_STEPS = 120
MAX_CALLS_PER_STEP = 20
MAX_EXTERNAL = 60
MAX_EXTERNAL_CHARS = 100_000
EXTERNAL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")


def _text(description: str) -> dict[str, str]:
    return {"type": "string", "description": description}


def _number(description: str) -> dict[str, str]:
    return {"type": "integer", "description": description}


def _list(description: str, items: dict[str, object]) -> dict[str, object]:
    return {"type": "array", "description": description, "items": items}


def _tool(name: str, description: str, /, *, required: tuple[str, ...] = (), **parameters: dict[str, object]) -> FunctionTool:
    schema = {"type": "object", "properties": parameters, "required": list(required), "additionalProperties": False}
    return FunctionTool(name=name, description=description, input_model=schema)  # no function: only declared


READING = {tool.name: tool for tool in (
    _tool(
        "list_files",
        "List the files of the project, optionally only those of a folder or whose path contains some text.",
        folder=_text("Folder, relative to the project root. Leave it out for the whole project."),
        contains=_text("Only paths that contain this text, for example 'test' or '.sql'."),
    ),
    _tool(
        "search_code",
        "Search the contents of the project's files, ignoring case. Gives path:line: text of each match.",
        required=("query",),
        query=_text("The exact text to look for: a name, a message, a route..."),
        folder=_text("Only inside this folder, relative to the project root."),
    ),
    _tool(
        "read_file",
        "Read a file of the project. Leave the lines out to read it whole: needed before changing it.",
        required=("path",),
        path=_text("Path relative to the project root."),
        start_line=_number("First line, from 1."),
        end_line=_number("Last line, included."),
    ),
    _tool(
        "find_definition",
        "Where a class, function, method or variable is defined, from the IDE's knowledge of the language.",
        required=("name",),
        name=_text("The exact name."),
    ),
    _tool(
        "find_references",
        "Everywhere a class, function, method or variable is used, from the IDE's knowledge of the language. "
        "Use it before changing a signature or behaviour.",
        required=("path", "line", "name"),
        path=_text("A file where the name appears."),
        line=_number("The line where it appears, from 1."),
        name=_text("The exact name."),
    ),
    _tool(
        "list_problems",
        "The compiler and linter errors and warnings the IDE shows now.",
        path=_text("Only those of this file. Leave it out for the whole project."),
    ),
    _tool(
        "git_history",
        "The latest commits of the project or of one file: hash, date and subject.",
        path=_text("Only the commits that touched this file or folder."),
    ),
    _tool(
        "git_changes",
        "What a commit changed, or the changes not committed yet.",
        commit=_text("Hash of the commit. Leave it out for the uncommitted changes."),
    ),
)}

ACTING = {tool.name: tool for tool in (
    _tool(
        "edit_file",
        "Replace a piece of a file. old_text must be exactly as in the file, spaces included, and appear only once.",
        required=("path", "old_text", "new_text"),
        path=_text("Path relative to the project root."),
        old_text=_text("The text to replace, with enough lines around it to be unique."),
        new_text=_text("What to put in its place. Empty deletes it."),
    ),
    _tool(
        "write_file",
        "Create a file, or replace all its content.",
        required=("path", "content"),
        path=_text("Path relative to the project root."),
        content=_text("The complete content."),
    ),
    _tool("delete_file", "Delete a file.", required=("path",), path=_text("Path relative to the project root.")),
    _tool(
        "rename_symbol",
        "Rename a class, function, method or variable everywhere, with the IDE's knowledge of the language.",
        required=("path", "line", "name", "new_name"),
        path=_text("A file where the name appears."),
        line=_number("The line where it appears, from 1."),
        name=_text("The name it has now."),
        new_name=_text("The new name."),
    ),
    _tool("run_check", "Run the project's tests or build, and get the end of the output."),
    _tool(
        "run_command",
        "Run a command in the project's folder, and get the end of its output. It cannot answer questions.",
        required=("command", "reason"),
        command=_text("The command, for the shell named in ENVIRONMENT."),
        reason=_text("Why it is needed, in a few words, in the language of the task: the developer reads it."),
        minutes=_number("Longest time it may take. 5 if left out, 15 at most."),
    ),
    _tool(
        "prove_fix",
        "Show that a bug is fixed: runs the command on the project as it was before your changes, with only the test files "
        "added, where it must fail, and then on your work, where it must pass. The developer sees the result.",
        required=("tests", "command"),
        tests=_list("The test files you wrote or changed for this bug, relative to the project root.", {"type": "string"}),
        command=_text("The command that runs only those tests, for the shell named in ENVIRONMENT."),
    ),
    _tool(
        "start_app",
        "Start the application, or another program that keeps running, and leave it on while you try it. With a port, it "
        "waits until the application listens there. It is stopped when the task ends.",
        required=("command", "reason"),
        command=_text("The command, for the shell named in ENVIRONMENT."),
        reason=_text("Why it is needed, in a few words, in the language of the task: the developer reads it."),
        port=_number("The port it listens on, if it does. It must be free: choose another if the usual one is taken."),
    ),
    _tool(
        "call_app",
        "Send an HTTP request to an application you have started, and get its status, headers and body.",
        required=("url",),
        url=_text("The address: http://localhost:PORT/... with the port you gave to start_app."),
        method={"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"], "description": "GET if left out."},
        headers={"type": "object", "description": "Extra headers.", "additionalProperties": {"type": "string"}},
        body=_text("The body. It goes as application/json unless the headers say otherwise."),
    ),
    _tool(
        "app_output",
        "What the application you started has written since you last looked, and whether it is still running.",
        id=_text("Which one, as start_app named it. Leave it out for the last one."),
    ),
    _tool(
        "stop_app",
        "Stop an application you started, for example to start it again with your changes.",
        id=_text("Which one, as start_app named it. Leave it out for the last one."),
    ),
    _tool(
        "read_page",
        "Read a web page, such as the documentation of a library. Gives its text, with its links. The developer has to allow it.",
        required=("url", "reason"),
        url=_text("The complete address, with https://."),
        reason=_text("Why it is needed, in a few words, in the language of the task: the developer reads it."),
        part=_number("A long page comes in parts: which one, from 1."),
    ),
    _tool(
        "update_plan",
        "Show the developer the steps of the task and how far you are. Send the whole list every time.",
        required=("steps",),
        steps=_list("The steps, in order.", {
            "type": "object",
            "properties": {
                "text": _text("The step, in a few words, in the language of the task."),
                "status": {"type": "string", "enum": ["pending", "doing", "done"]},
            },
            "required": ["text", "status"],
        }),
    ),
    _tool(
        "propose_plan",
        "Show the developer the plan of the task and wait: they approve it, change it or say no. Until they approve one, "
        "nothing can be changed.",
        required=("steps",),
        steps=_list("What you will do, in order, each in a sentence, in the language of the task.", {"type": "string"}),
        notes=_text("Only if needed: decisions you made or doubts, in one or two sentences."),
    ),
    _tool(
        "ask_developer",
        "Ask the developer to decide something important that you cannot find out.",
        required=("question",),
        question=_text("One question, in the language of the task."),
        options=_list("Up to 4 short answers to choose from.", {"type": "string"}),
    ),
    _tool(
        "remember",
        "Write down a lasting fact about the project, for all later conversations of the team.",
        required=("note",),
        note=_text("The fact, in one sentence."),
    ),
    _tool(
        "ask_helpers",
        "Give independent searches or questions about the code to helpers that work at the same time. They only read, "
        "see the project as it was before your changes, and know nothing of this conversation.",
        required=("questions",),
        questions=_list("Up to 4 complete questions, each with everything the helper needs to know.", {"type": "string"}),
    ),
    _tool(
        "share_work",
        "Give independent parts of the changes to helpers that work at the same time, each in its own copy of your work as it "
        "is now. Their changes are then put together with yours. They know nothing of this conversation, so say it all. No two "
        "parts may touch the same files.",
        required=("parts",),
        parts=_list("From 2 to 4 parts.", {
            "type": "object",
            "properties": {
                "title": _text("The part, in a few words, in the language of the task."),
                "task": _text("Everything the helper needs: what to change, in which files, the names to use and what must stay as it is."),
                "simple": {"type": "boolean", "description": "True if it is routine work: a quicker model does it, if there is one."},
            },
            "required": ["title", "task"],
        }),
    ),
)}


@dataclass(frozen=True)
class Call:
    id: str
    name: str
    arguments: dict[str, object]


@dataclass(frozen=True)
class Step:
    """What the model asked for once, and what the IDE found."""

    text: str
    calls: list[Call]
    results: dict[str, str]  # call id -> text


@dataclass(frozen=True)
class ToolUse:
    """The tools of one request and what was done with them so far."""

    tools: tuple[FunctionTool, ...] = ()
    steps: list[Step] = field(default_factory=list)
    last: bool = False  # no more calls: the model has to answer with what it knows

    def messages(self, prompt: str) -> list[Message]:
        """The conversation with the model: the request, then each round of calls and results."""
        messages = [Message(role="user", contents=[prompt])]
        for step in self.steps:
            said = [Content.from_text(step.text)] if step.text else []
            calls = [Content.from_function_call(c.id, c.name, arguments=json.dumps(c.arguments)) for c in step.calls]
            results = [Content.from_function_result(c.id, result=step.results[c.id]) for c in step.calls]
            messages.append(Message(role="assistant", contents=[*said, *calls]))
            messages.append(Message(role="tool", contents=results))
        return messages


def parse_tool_use(body: dict, settings: Settings, *, acting: bool = False) -> ToolUse:
    """The tools a request brings. Only the agent mode may have those that act, and external ones."""
    names = body.get("tools", [])
    if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
        raise AssistError("'tools' must be a list of names.")
    catalog = READING | ACTING if acting else READING
    if not settings.web_pages:
        catalog = {name: tool for name, tool in catalog.items() if name != "read_page"}
    known = tuple(tool for name, tool in catalog.items() if name in names) if settings.tools else ()
    if acting and known:
        known += _parse_external(body.get("external", []))
    steps = parse_steps(body, settings)
    if steps and not known:
        raise AssistError("'steps' needs 'tools'.")
    return ToolUse(known, steps, body.get("last") is True)


def parse_steps(body: dict, settings: Settings) -> list[Step]:
    """What was done so far, as the IDE tells it."""
    steps = body.get("steps", [])
    if not isinstance(steps, list) or len(steps) > MAX_STEPS:
        raise AssistError(f"'steps' must be a list of at most {MAX_STEPS} steps.")
    parsed = [_parse_step(step) for step in steps]
    size = sum(len(text) for step in parsed for text in step.results.values())
    if size > settings.max_context_chars:
        raise AssistError(f"The results add up to {size} characters; the limit is {settings.max_context_chars}.")
    return parsed


def _parse_external(raw: object) -> tuple[FunctionTool, ...]:
    if not isinstance(raw, list) or len(raw) > MAX_EXTERNAL or len(json.dumps(raw)) > MAX_EXTERNAL_CHARS:
        raise AssistError(f"'external' must be a list of at most {MAX_EXTERNAL} tools and {MAX_EXTERNAL_CHARS} characters.")
    tools: dict[str, FunctionTool] = {}
    for item in raw:
        name = item.get("name") if isinstance(item, dict) else None
        if not isinstance(name, str) or not EXTERNAL_NAME.fullmatch(name) or name in tools or name in READING | ACTING:
            raise AssistError("Every external tool needs a name of its own, of up to 64 letters, numbers, '_' or '-'.")
        description, parameters = item.get("description", ""), item.get("parameters")
        if not isinstance(description, str) or not isinstance(parameters, dict) or parameters.get("type") != "object":
            raise AssistError(f"The external tool {name!r} needs a description and the JSON schema of its parameters.")
        tools[name] = FunctionTool(name=name, description=description or name, input_model=parameters)
    return tuple(tools.values())


def _parse_step(raw: object) -> Step:
    try:
        calls = [Call(c["id"], c["name"], c["arguments"]) for c in raw["calls"]]
        results = {r["id"]: r["text"] for r in raw["results"]}
        text = raw.get("text", "")
    except (AttributeError, KeyError, TypeError) as exc:
        raise AssistError('Every step must look like {"calls": [...], "results": [...]}.') from exc
    valid = (
        isinstance(text, str)
        and 0 < len(calls) <= MAX_CALLS_PER_STEP
        and all(isinstance(c.id, str) and isinstance(c.name, str) and isinstance(c.arguments, dict) for c in calls)
        and all(isinstance(result, str) for result in results.values())
        and len({c.id for c in calls}) == len(calls)
        and {c.id for c in calls} == set(results)
    )
    if not valid:
        raise AssistError("Every call of a step needs an id, a name, its arguments and one result.")
    return Step(text, calls, results)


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

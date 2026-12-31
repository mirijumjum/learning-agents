"""Demo mode: an offline scripted model that always builds the same tiny adder, whatever you ask.

It exists to check the installation, the server and the workflow without a model or a key.
The first version of the code has a deliberate bug so the fix loop can be seen.
"""

from __future__ import annotations

import json
import re

from agent_framework import BaseChatClient, ChatResponse, ChatResponseUpdate, Content, Message, ResponseStream

from devfactory.agents import ClientFactory
from devfactory.config import Settings

_TASK = """\
TASK: Command line adder (demo)

REQUIREMENTS
REQ-1: Add two numbers.

ACCEPTANCE CRITERIA
AC-1: Given 2 and 3, when added, then the result is 5
AC-2: Given the arguments 2 3, when the program runs, then it prints 5

INTERFACE CONTRACT
app.core.add(a: int, b: int) -> int ; python -m app A B"""

_CORE = '''\
def add(a: int, b: int) -> int:
    """Return a + b."""
    return a {op} b
'''

_MAIN = """\
import sys

from app.core import add


def main(argv: list[str] | None = None) -> int:
    a, b = (int(x) for x in (sys.argv[1:] if argv is None else argv))
    print(add(a, b))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
"""

_TESTS = {
    "unit_tester": (
        "tests/unit/test_core.py",
        "from app.core import add\n\n\ndef test_ac1_adds():\n    assert add(2, 3) == 5\n",
    ),
    "integration_tester": (
        "tests/integration/test_main.py",
        "from app.__main__ import main\n\n\ndef test_ac2_entry_point(capsys):\n"
        '    assert main(["2", "3"]) == 0\n    assert capsys.readouterr().out == "5\\n"\n',
    ),
    "e2e_tester": (
        "tests/e2e/test_cli.py",
        "import subprocess\nimport sys\n\n\ndef test_ac2_cli():\n"
        '    run = subprocess.run([sys.executable, "-m", "app", "2", "3"], capture_output=True, text=True, timeout=30)\n'
        '    assert run.stdout.strip() == "5"\n',
    ),
}


def _block(path: str, body: str) -> str:
    return f"=== FILE: {path} ===\n{body}=== END FILE ===\n"


def question_of(prompt: str) -> str:
    """The first line of what the developer asks: it goes at the end (devfactory.assist)."""
    return prompt.rsplit("QUESTION:\n", 1)[-1].split("\n")[0]


def create(settings: Settings) -> ClientFactory:
    return DemoClient


class DemoClient(BaseChatClient):
    def __init__(self, role: str, tier: str | None = None) -> None:
        super().__init__()
        self.role = role
        self.tier = tier

    def _inner_get_response(self, *, messages, stream, options, **kwargs):  # type: ignore[override]
        prompt = "\n".join(m.text for m in messages if m.role == "user")
        found = "\n".join(c.result or "" for m in messages if m.role == "tool" for c in m.contents)
        may_look = options.get("tools") and options.get("tool_choice") != "none" and not found
        call = self._tool_call(prompt) if may_look else None
        if self.role == "assist_agent" and options.get("tool_choice") != "none":
            call = self._agent_step(sum(m.role == "tool" for m in messages), options.get("tools") or [], prompt)
        answer = "" if call else self._answer(f"{found}\n{prompt}" if self.role == "assist_propose" else prompt)
        contents = [call] if call else [Content.from_text(word) for word in re.findall(r"\S+\s*|\s+", answer)]
        if stream:
            async def pieces():
                for content in contents:
                    yield ChatResponseUpdate(contents=[content], role="assistant", model="demo")

            return ResponseStream(pieces(), finalizer=ChatResponse.from_updates)

        async def whole():
            return ChatResponse(messages=[Message(role="assistant", contents=[call or answer])], model="demo")

        return whole()

    @staticmethod
    def _agent_step(done: int, tools: list, prompt: str) -> Content | None:
        """The agent mode at work: a plan (shown for approval if the developer wants to), the page the task links to, a
        file, the check and the end."""
        def plan(*statuses: str) -> dict:
            steps = zip(("Look at the project", "Write a demo file"), statuses, strict=True)
            return {"steps": [{"text": text, "status": status} for text, status in steps]}

        may = {tool.name for tool in tools}
        page = re.search(r"https?://[^\s<>\")]+", prompt)
        script = [
            ("propose_plan", {"steps": ["Look at the project", "Write a demo file"], "notes": "This is the demo's plan."}),
            ("update_plan", plan("doing", "pending")),
            ("list_files", {}),
            ("read_page", {"url": page.group().rstrip(".,;:") if page else "", "reason": "The task links to it."}),
            ("write_file", {"path": "demo-agent.md", "content": "# Demo\n\nWritten by the agent mode, with no model.\n"}),
            ("run_check", {}),
            ("update_plan", plan("done", "done")),
        ]
        script = [(name, arguments) for name, arguments in script if name not in ("propose_plan", "read_page") or (name in may and arguments.get("url") != "")]
        if done >= len(script):
            return None
        name, arguments = script[done]
        return Content.from_function_call(f"demo-{done}", name, arguments=arguments)

    def _tool_call(self, prompt: str) -> Content | None:
        """Shows the tools at work: a question looks for its longest word, and "DEMO-READ <path>" reads that file."""
        if read := re.search(r"DEMO-READ (\S+)", prompt):
            return Content.from_function_call("demo-1", "read_file", arguments={"path": read.group(1)})
        if self.role == "assist_ask":
            word = max(re.findall(r"\w+", question_of(prompt)) or ["TODO"], key=len)
            return Content.from_function_call("demo-1", "search_code", arguments={"query": word})
        return None

    def _answer(self, prompt: str) -> str:
        if self.role.startswith(("assist_", "teams_")):
            return self._assist(prompt)
        if self.role == "analyst":
            return _TASK
        if self.role == "coder":
            op = "+" if "The verification failed" in prompt else "-"
            return (
                _block("app/__init__.py", "")
                + _block("app/core.py", _CORE.format(op=op))
                + _block("app/__main__.py", _MAIN)
            )
        if self.role in _TESTS:
            return _block(*_TESTS[self.role])
        if self.role == "translator":
            return prompt.split("\n", 1)[0] + "\n\n(demo translation)"
        return f"# Demo {self.role}\n\nUsage: `python -m app 2 3`"

    @staticmethod
    def _next_edit(prompt: str) -> str:
        """If the latest edit changed one word for another, the next line that still has the old one."""
        edits, file = prompt.split("\n\nTHE DEVELOPER IS AT LINE ", 1)
        number, text = file.split("\n", 1)
        last = edits.rsplit("--- ", 1)[-1].split("\n")[1:]
        words = [re.findall(r"\w+", "\n".join(line[1:] for line in last if line.startswith(sign))) for sign in "-+"]
        changed = {(a, b) for a, b in zip(*words) if a != b} if len(words[0]) == len(words[1]) else set()
        lines = text.split("\n")[2:-1]
        if len(changed) == 1:
            (old, new), = changed
            word = re.compile(rf"\b{old}\b")
            for line in [*lines[int(number) - 1:], *lines]:
                if word.search(line):
                    return f"=== OLD ===\n{line}\n=== NEW ===\n{word.sub(new, line)}\n=== END ==="
        return "NONE"

    @staticmethod
    def _document(prompt: str) -> str:
        """The first table of the data as it is, or a table of its own if there is none."""
        source = re.search(r'^TABLE "(.+)": \d+ rows$', prompt, re.MULTILINE)
        wanted = re.search(r"^FORMAT: (xlsx|pdf|pptx|docx)$", prompt, re.MULTILINE)
        table = {"source": source.group(1)} if source else {"columns": ["Item", "Amount"], "rows": [["One", 1], ["Two", 2]]}
        chart = {} if source else {"chart": {"type": "bar", "labels": "Item", "values": ["Amount"]}}
        section = {"heading": "Demo", "text": ["No model was used."], "table": table, **chart}
        return json.dumps({"format": wanted.group(1) if wanted else "xlsx", "language": "en", "title": "Demo document", "sections": [section]})

    def _assist(self, prompt: str) -> str:
        if self.role == "assist_ask":
            return f"Demo answer{' of the fast model' if self.tier == 'fast' else ''} to: " + question_of(prompt)
        if self.role == "assist_complete":
            return "demo completion"
        if self.role == "assist_next_edit":
            return self._next_edit(prompt)
        if self.role == "teams_chat":
            message = prompt.rsplit("THEIR MESSAGE:\n", 1)[-1]
            return "DOCUMENT" if re.search(r"excel|word|pdf|powerpoint", message, re.IGNORECASE) else f"Demo answer to: {message}"
        if self.role == "assist_document":
            return self._document(prompt)
        if self.role == "assist_agent":
            return "Demo task: I wrote `demo-agent.md`. No model was used."
        if self.role == "assist_summary":
            return "Demo summary: no model read the steps."
        if self.role == "assist_review":
            target = re.search(r"^\+\+\+ b/(.+)$", prompt, re.MULTILINE)
            path = target.group(1) if target else "unknown.txt"
            return f"FINDING: {path}:1 | warning | Demo finding\n\nSUMMARY:\nDemo review."
        if self.role.startswith("assist_guide_"):
            paths = re.findall(r"^=== FILE: (.+?) ===$", prompt, re.MULTILINE)
            return "Demo notes: no model read the code.\n\n## Files\n\n" + "\n".join(f"- `{path}`" for path in paths)
        # assist_propose: append a line to the first file. "DEMO-BROKEN" in the instruction makes the
        # first answer unreadable, to exercise the retry.
        if "DEMO-BROKEN" in prompt and "could not be used" not in prompt:
            return "SUMMARY:\nBroken.\n=== FILE: x.cs ===\nnot closed"
        first = re.search(r"^=== FILE: (.+?) ===\n(.*?)^=== END FILE ===", prompt, re.DOTALL | re.MULTILINE)
        path, content = first.groups() if first else ("new.txt", "")
        content = re.sub(r"^(<{7}|\|{7}|>{7})( .*)?\n", "", content, flags=re.MULTILINE)  # the marks of a Git conflict
        return f"SUMMARY:\nDemo change.\n\n=== FILE: {path} ===\n{content}// changed by the demo\n=== END FILE ===\n"

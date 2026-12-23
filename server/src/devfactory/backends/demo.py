"""Demo mode: an offline scripted model that always builds the same tiny adder, whatever you ask.

It exists to check the installation, the server and the workflow without a model or a key.
The first version of the code has a deliberate bug so the fix loop can be seen.
"""

from __future__ import annotations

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


def create(settings: Settings) -> ClientFactory:
    return DemoClient


class DemoClient(BaseChatClient):
    def __init__(self, role: str) -> None:
        super().__init__()
        self.role = role

    def _inner_get_response(self, *, messages, stream, options, **kwargs):  # type: ignore[override]
        prompt = "\n".join(m.text for m in messages if m.role == "user")
        answer = self._answer(prompt)
        if stream:
            async def pieces():
                for word in re.findall(r"\S+\s*|\s+", answer):
                    yield ChatResponseUpdate(contents=[Content.from_text(word)], role="assistant", model="demo")

            return ResponseStream(pieces(), finalizer=ChatResponse.from_updates)

        async def whole():
            return ChatResponse(messages=[Message(role="assistant", contents=[answer])], model="demo")

        return whole()

    def _answer(self, prompt: str) -> str:
        if self.role.startswith("assist_"):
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

    def _assist(self, prompt: str) -> str:
        if self.role == "assist_ask":
            return "Demo answer to: " + prompt.split("\n")[1]
        if self.role == "assist_review":
            target = re.search(r"^\+\+\+ b/(.+)$", prompt, re.MULTILINE)
            path = target.group(1) if target else "unknown.txt"
            return f"FINDING: {path}:1 | warning | Demo finding\n\nSUMMARY:\nDemo review."
        # assist_propose: append a line to the first file. "DEMO-BROKEN" in the instruction makes the
        # first answer unreadable, to exercise the retry.
        if "DEMO-BROKEN" in prompt and "could not be used" not in prompt:
            return "SUMMARY:\nBroken.\n=== FILE: x.cs ===\nnot closed"
        first = re.search(r"^=== FILE: (.+?) ===\n(.*?)^=== END FILE ===", prompt, re.DOTALL | re.MULTILINE)
        path, content = first.groups() if first else ("new.txt", "")
        return f"SUMMARY:\nDemo change.\n\n=== FILE: {path} ===\n{content}// changed by the demo\n=== END FILE ===\n"

"""Measures the agent: the sample tasks of measure_tasks, done by the model of this server.

    patolink measure                      every task, once
    patolink measure --repeat 3           three times each: a model does not always answer the same
    patolink measure --compare            what each model did the last time, side by side

It works as the IDE does (the same instructions, the same tools, one request after another), with a small project of
Python in a temporary folder in place of the developer's. Whether a task is solved is decided by its check.py, which the
model never sees. The code the model writes runs on this computer, without the server's keys.

To add a task: a folder in measure_tasks with task.md (what is asked), project/ (the files) and check.py (it runs in the
folder of the project, and fails if the task is not solved).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import datetime
from importlib import resources
from pathlib import Path

from patolink import assist
from patolink.agents import ClientFactory
from patolink.config import ConfigError, Settings
from patolink.errors import AssistError
from patolink.failures import describe_failure
from patolink.tools import Call

log = logging.getLogger("patolink")

MAX_ROUNDS = 30
MAX_RESULT_CHARS = 12_000
CHECK_SECONDS = 60
# Enough to start Python on Linux and Windows; API keys and tokens are NOT passed on.
SAFE_ENV = ("PATH", "SYSTEMROOT", "TEMP", "TMP", "HOME", "LANG")
ENVIRONMENT = (
    "System: Python, only with its standard library.\nrun_check runs: python -m unittest discover\n"
    "Nobody is watching: decide by yourself, and say in the final answer what you assumed."
)


@dataclass(frozen=True)
class Outcome:
    task: str
    solved: bool
    seconds: float
    tokens: int
    rounds: int
    reason: str = ""  # why it is not solved


def task_names() -> list[str]:
    return sorted(folder.name for folder in _tasks().iterdir() if (folder / "task.md").is_file())


def _tasks() -> Path:
    return Path(str(resources.files("patolink").joinpath("measure_tasks")))


class Project:
    """The files of a task, and the tools of the model over them."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.tools: dict[str, Callable[[dict], str]] = {
            "list_files": lambda args: "\n".join(self._files()) or "No files.",
            "search_code": self._search,
            "read_file": self._read,
            "edit_file": self._edit,
            "write_file": self._write,
            "delete_file": self._delete,
            "run_check": lambda args: self._check(),
            "update_plan": lambda args: "Shown.",
        }

    def run(self, call: Call) -> str:
        """The result of a tool. What goes wrong is told to the model."""
        try:
            tool = self.tools.get(call.name)
            text = tool(call.arguments) if tool else f'Error: there is no tool "{call.name}".'
        except (AssistError, OSError, ValueError) as exc:
            text = f"Error: {exc}"
        return text if len(text) <= MAX_RESULT_CHARS else text[:MAX_RESULT_CHARS] + "\n(cut)"

    def python(self, *arguments: str) -> tuple[bool, str]:
        env = {name: os.environ[name] for name in SAFE_ENV if name in os.environ}
        env |= {"PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": str(self.folder), "PYTHONIOENCODING": "utf-8"}
        try:
            run = subprocess.run(
                [sys.executable, *arguments], cwd=self.folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, timeout=CHECK_SECONDS, encoding="utf-8", errors="replace",
            )  # fmt: skip
        except subprocess.TimeoutExpired:
            return False, f"It did not end in {CHECK_SECONDS} seconds."
        return run.returncode == 0, run.stdout.strip()

    def _check(self) -> str:
        # Each folder of tests by itself: they are plain folders, without __init__.py.
        passed, output = self.python("-m", "unittest", "discover", "-s", "tests", "-t", "tests") if (self.folder / "tests").is_dir() else (True, "There are no tests.")
        return f"{'It passes' if passed else 'It fails'}.\n{output}"

    def _files(self) -> list[str]:
        return sorted(p.relative_to(self.folder).as_posix() for p in self.folder.rglob("*") if p.is_file() and "__pycache__" not in p.parts)

    def _path(self, args: dict) -> tuple[str, Path]:
        name = assist.check_repo_path(args.get("path"))
        path = (self.folder / name).resolve()
        if not path.is_relative_to(self.folder):
            raise AssistError(f"{name} is outside the project.")
        return name, path

    def _existing(self, args: dict) -> tuple[str, Path]:
        name, path = self._path(args)
        if not path.is_file():
            raise AssistError(f"there is no file {name} in the project.")
        return name, path

    def _search(self, args: dict) -> str:
        query = str(args.get("query", "")).lower()
        if not query:
            raise AssistError('"query" is missing.')
        found = [
            f"{name}:{number}: {line}" for name in self._files()
            for number, line in enumerate((self.folder / name).read_text(encoding="utf-8", errors="replace").splitlines(), 1)
            if query in line.lower()
        ]  # fmt: skip
        return "\n".join(found) or f'Nothing contains "{query}".'

    def _read(self, args: dict) -> str:
        name, path = self._existing(args)
        content = path.read_text(encoding="utf-8")
        start, end = args.get("start_line"), args.get("end_line")
        if isinstance(start, int) or isinstance(end, int):
            first = max(start or 1, 1)
            return "\n".join(f"{i}: {line}" for i, line in enumerate(content.splitlines()[first - 1 : end or None], first))
        return assist.render_files([assist.SourceFile(name, content)])

    def _edit(self, args: dict) -> str:
        name, path = self._existing(args)
        old, new = args.get("old_text"), args.get("new_text")
        if not isinstance(old, str) or not old or not isinstance(new, str):
            raise AssistError('"old_text" and "new_text" are needed.')
        content = path.read_text(encoding="utf-8")
        if (times := content.count(old)) != 1:
            raise AssistError(f"old_text appears {times} times in {name}: it must be exact and appear once.")
        path.write_text(content.replace(old, new), encoding="utf-8")
        return f"Changed {name}."

    def _write(self, args: dict) -> str:
        name, path = self._path(args)
        if not isinstance(args.get("content"), str):
            raise AssistError('"content" is missing.')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(args["content"], encoding="utf-8")
        return f"Written {name}."

    def _delete(self, args: dict) -> str:
        name, path = self._existing(args)
        path.unlink()
        return f"Deleted {name}."


async def measure_task(name: str, settings: Settings, factory: ClientFactory, tier: str | None = None) -> Outcome:
    """Gives a task to the model, and checks what it leaves."""
    source = _tasks() / name
    started, tokens, rounds, reason = time.monotonic(), 0, 0, ""
    with tempfile.TemporaryDirectory(prefix="patolink-measure-", ignore_cleanup_errors=True) as temporary:
        project = Project(Path(temporary).resolve() / "project")
        shutil.copytree(source / "project", project.folder, ignore=shutil.ignore_patterns("__pycache__"))
        body: dict = {
            "question": (source / "task.md").read_text(encoding="utf-8"), "environment": ENVIRONMENT,
            "tools": list(project.tools), "steps": [], "model": tier,
        }  # fmt: skip
        try:
            while True:
                stream = assist.AskStream(settings, factory, {**body, "last": rounds == MAX_ROUNDS}, agent=True)
                try:
                    text = "".join([piece async for piece in stream.pieces()])
                finally:
                    tokens += stream.meter.used
                rounds += 1
                if not stream.calls:
                    break
                results = [{"id": call.id, "text": await asyncio.to_thread(project.run, call)} for call in stream.calls]
                body["steps"].append({"text": text, "calls": [asdict(call) for call in stream.calls], "results": results})
        except Exception as exc:  # the others go on: a model that fails in one task is a result too
            log.debug("task %s failed", name, exc_info=exc)
            reason = f"The model failed: {describe_failure(exc)[1]}"
        seconds = time.monotonic() - started
        if reason:
            solved = False
        else:
            shutil.copy(source / "check.py", project.folder / "_check.py")
            solved, output = await asyncio.to_thread(project.python, "_check.py")
            reason = "" if solved else (output.splitlines() or ["The check failed."])[-1]
    return Outcome(name, solved, round(seconds, 1), tokens, rounds, reason[:300])


async def measure(settings: Settings, factory: ClientFactory, names: list[str], repeat: int = 1, tier: str | None = None, say: Callable[[str], None] = print) -> list[Outcome]:
    """Every task, one after another, telling each result. Keeps them for `--compare`."""
    if settings.mode == "demo":
        raise ConfigError("The demo mode has no model to measure: set PATOLINK_MODE to palantir or local.")
    if unknown := sorted(set(names) - set(task_names())):
        raise ConfigError(f"There is no task {', '.join(unknown)}. There are: {', '.join(task_names())}")
    model = getattr(settings.models, tier or "strong")
    say(f"Model: {model}")
    outcomes = []
    for name in names or task_names():
        for _ in range(repeat):
            outcome = await measure_task(name, settings, factory, tier)
            outcomes.append(outcome)
            say(f"{'ok  ' if outcome.solved else 'FAIL'} {name:<18}{outcome.seconds:>8.1f} s {outcome.tokens:>10,} tokens {outcome.rounds:>3} rounds  {outcome.reason}".rstrip())
    say(_total(model, outcomes))
    _save(settings, model, outcomes)
    return outcomes


def _total(model: str, outcomes: list[Outcome]) -> str:
    solved, count = sum(o.solved for o in outcomes), len(outcomes)
    return (
        f"{model}: {solved} of {count} solved ({100 * solved // count}%), {sum(o.seconds for o in outcomes) / count:.1f} s and "
        f"{sum(o.tokens for o in outcomes) // count:,} tokens per task"
    )


def _results(settings: Settings) -> Path:
    return settings.data_dir / "measures.jsonl"


def _save(settings: Settings, model: str, outcomes: list[Outcome]) -> None:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    line = json.dumps({"when": datetime.now().isoformat(timespec="seconds"), "model": model, "outcomes": [asdict(o) for o in outcomes]})
    with _results(settings).open("a", encoding="utf-8") as file:
        file.write(line + "\n")


def compare(settings: Settings) -> str:
    """The last measure of each model, side by side: the tasks in rows, the models in columns."""
    if not _results(settings).is_file():
        return "Nothing has been measured yet: run patolink measure."
    runs: dict[str, dict] = {}
    for line in _results(settings).read_text(encoding="utf-8").splitlines():
        run = json.loads(line)
        runs.pop(run["model"], None)
        runs[run["model"]] = {**run, "outcomes": [Outcome(**o) for o in run["outcomes"]]}
    widths = {model: max(len(model), 12) + 2 for model in runs}

    def row(title: str, cell: Callable[[list[Outcome]], str]) -> str:
        return f"{title:<18}" + "".join(f"{cell(run['outcomes']):>{widths[model]}}" for model, run in runs.items())

    def solved(outcomes: list[Outcome]) -> str:
        return f"{sum(o.solved for o in outcomes)}/{len(outcomes)}" if outcomes else "-"

    tasks = sorted({o.task for run in runs.values() for o in run["outcomes"]})
    return "\n".join([
        " " * 18 + "".join(f"{model:>{widths[model]}}" for model in runs),
        *(row(task, lambda outcomes, task=task: solved([o for o in outcomes if o.task == task])) for task in tasks),
        row("solved", solved),
        row("seconds per task", lambda outcomes: f"{sum(o.seconds for o in outcomes) / len(outcomes):.1f}"),
        row("tokens per task", lambda outcomes: f"{sum(o.tokens for o in outcomes) // len(outcomes):,}"),
        *(["", "Not all of them did the same tasks: compare them task by task."] if len({tuple(sorted(o.task for o in run["outcomes"])) for run in runs.values()}) > 1 else []),
    ])  # fmt: skip

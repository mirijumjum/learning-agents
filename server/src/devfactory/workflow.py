"""The Agent Framework graph.

    analyst -> coder -+-> unit_tester ---------+
                 ^    +-> integration_tester --+-> verifier -+-> user_docs -+-> translator
                 |    +-> e2e_tester ----------+       |     +-> tech_docs -+
                 +------------- fix (bounded) ---------+

The testers run in parallel, the verifier is plain Python (no LLM), and only the verifier
decides whether to loop back.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from agent_framework import Executor, Workflow, WorkflowBuilder, WorkflowContext, handler

from devfactory import files as fp
from devfactory.config import LANGUAGES, Settings
from devfactory.agents import ClientFactory, Meter, Team
from devfactory.sandbox import PYTEST_INI, TestRun, run_tests

LAYERS = ("unit", "integration", "e2e")
Progress = Callable[[str], None]


# --- Messages ----------------------------------------------------------------
@dataclass
class JobRequest:
    prompt: str


@dataclass
class CodeBundle:
    task: str
    code: dict[str, str]
    round: int = 0
    previous_tests: dict[str, dict[str, str]] = field(default_factory=dict)
    failures: str = ""


@dataclass
class TestBundle:
    layer: str
    tests: dict[str, str]
    source: CodeBundle


@dataclass
class FixRequest:
    previous: CodeBundle
    tests: dict[str, dict[str, str]]
    failures: str


@dataclass
class Verified:
    task: str
    code: dict[str, str]
    tests: dict[str, str]
    run: TestRun
    rounds: int
    uncovered: list[str]


@dataclass
class DocBundle:
    name: str  # "user-guide" | "technical"
    text: str
    source: Verified


@dataclass
class JobResult:
    status: str  # "passed" | "tests_failed" | "not_executed"
    rounds: int
    tokens: int
    uncovered: list[str]


async def ask_for_files(team: Team, role: str, prompt: str, prefix: str) -> dict[str, str]:
    """Ask for file blocks; give the agent one chance to repair a malformed or invalid answer."""
    answer = await team.ask(role, prompt)
    try:
        result = fp.parse_files(answer, prefix)
        if errors := fp.syntax_errors(result):
            raise fp.FileProtocolError("Syntax errors:\n" + "\n".join(errors))
    except fp.FileProtocolError as exc:
        answer = await team.ask(role, f"{prompt}\n\nYour previous answer was rejected: {exc}\nSend all files again.")
        result = fp.parse_files(answer, prefix)  # syntax errors that remain are caught by the verifier
    return result


def _only_tests_are_broken(failures: str) -> bool:
    """A syntax error inside a test file is the tester's job, not the coder's."""
    if not failures.startswith("Syntax errors:"):
        return False
    return all(line.startswith("tests/") for line in failures.splitlines()[1:] if line)


def uncovered_criteria(task: str, tests: dict[str, str]) -> list[str]:
    """Acceptance criteria that no test name mentions (AC-3 -> 'ac3')."""
    wanted = sorted({int(n) for n in re.findall(r"^\s*AC-(\d+)", task, re.MULTILINE)})
    names = " ".join(re.findall(r"def (test_\w+)", "\n".join(tests.values()))).lower()
    return [f"AC-{n}" for n in wanted if not re.search(rf"ac_?{n}(?!\d)", names)]


# --- Executors ---------------------------------------------------------------
class _Step(Executor):
    def __init__(self, id: str, team: Team, project: Path, progress: Progress) -> None:
        super().__init__(id=id)
        self.team = team
        self.project = project
        self.progress = progress


class Analyst(_Step):
    @handler
    async def write_task(self, request: JobRequest, ctx: WorkflowContext[CodeBundle | str]) -> None:
        self.progress("analyst: writing the task, requirements and acceptance criteria")
        prompt = f"Request:\n{request.prompt}"
        task = fp.clean_answer(await self.team.ask("analyst", prompt))
        if not re.search(r"^\s*AC-1\b", task, re.MULTILINE):
            retry = f"{prompt}\n\nYour answer had no 'AC-1:' line. Follow the requested format exactly."
            task = fp.clean_answer(await self.team.ask("analyst", retry))
        (self.project.parent / "task.txt").write_text(task + "\n", encoding="utf-8")
        await ctx.send_message(task)


class Coder(_Step):
    @handler
    async def implement(self, task: str, ctx: WorkflowContext[CodeBundle]) -> None:
        self.progress("coder: implementing the task")
        code = await ask_for_files(self.team, "coder", f"Task document:\n{task}", "app/")
        await self._publish(CodeBundle(task=task, code=code), ctx)

    @handler
    async def fix(self, request: FixRequest, ctx: WorkflowContext[CodeBundle]) -> None:
        previous = request.previous
        code = previous.code
        if not _only_tests_are_broken(request.failures):
            self.progress(f"coder: fixing the code (round {previous.round + 1})")
            # Tests are shown as plain fences, not as file blocks, so they are not echoed back.
            tests = "\n".join(
                f"# {path}\n```python\n{body}```"
                for layer in request.tests.values()
                for path, body in layer.items()
            )
            prompt = (
                f"Task document:\n{previous.task}\n\nYour current code:\n{fp.render(previous.code)}\n\n"
                f"Tests (read only):\n{tests}\n\nThe verification failed:\n{request.failures}\n\n"
                "Fix the code. Answer only with files under app/."
            )
            try:
                # Merge: a model that returns only the changed files must not delete the others.
                code = previous.code | await ask_for_files(self.team, "coder", prompt, "app/")
            except fp.FileProtocolError as exc:
                self.progress(f"coder: no usable fix, keeping the previous code ({exc})")
        bundle = CodeBundle(previous.task, code, previous.round + 1, request.tests, request.failures)
        await self._publish(bundle, ctx)

    async def _publish(self, bundle: CodeBundle, ctx: WorkflowContext[CodeBundle]) -> None:
        for stale in (self.project / "app").rglob("*.py"):
            stale.unlink()
        fp.write_files(self.project, bundle.code)
        await ctx.send_message(bundle)


class Tester(_Step):
    def __init__(self, layer: str, team: Team, project: Path, progress: Progress) -> None:
        super().__init__(f"{layer}_tester", team, project, progress)
        self.layer = layer

    @handler
    async def write_tests(self, bundle: CodeBundle, ctx: WorkflowContext[TestBundle]) -> None:
        previous = bundle.previous_tests.get(self.layer)
        # Only rewrite the layer that failed: cheaper, and the other tests stay as a fixed target.
        if previous and f"tests/{self.layer}/" not in bundle.failures.replace("\\", "/"):
            await ctx.send_message(TestBundle(self.layer, previous, bundle))
            return
        self.progress(f"{self.id}: writing {self.layer} tests")
        prompt = f"Task document:\n{bundle.task}\n\nPublic API:\n{fp.public_api(bundle.code)}"
        if self.layer == "e2e":
            prompt += f"\n\nCommand line entry point:\n{bundle.code.get('app/__main__.py', '(missing app/__main__.py)')}"
        if previous:
            prompt += (
                f"\n\nYour previous tests:\n{fp.render(previous)}\n\nThey failed:\n{bundle.failures}\n"
                "Keep every test that matches the task document; fix only the ones that contradict it."
            )
        tests = await ask_for_files(self.team, self.id, prompt, f"tests/{self.layer}/")
        await ctx.send_message(TestBundle(self.layer, tests, bundle))


class Verifier(_Step):
    def __init__(self, settings: Settings, team: Team, project: Path, progress: Progress) -> None:
        super().__init__("verifier", team, project, progress)
        self.settings = settings

    @handler
    async def verify(self, bundles: list[TestBundle], ctx: WorkflowContext[FixRequest | Verified]) -> None:
        source = bundles[0].source
        by_layer = {b.layer: b.tests for b in bundles}
        tests = {path: body for layer in by_layer.values() for path, body in layer.items()}
        for stale in (self.project / "tests").rglob("*.py"):
            stale.unlink()
        fp.write_files(self.project, tests)
        (self.project / "pytest.ini").write_text(PYTEST_INI, encoding="utf-8")

        if errors := fp.syntax_errors({**source.code, **tests}):
            run = TestRun(executed=False, passed=False, output="Syntax errors:\n" + "\n".join(errors))
        else:
            self.progress(f"verifier: running tests (sandbox={self.settings.sandbox})")
            run = await run_tests(self.project, self.settings)

        can_retry = source.round < self.settings.max_fix_rounds
        sandbox_broken = not run.executed and not run.passed and not run.output.startswith("Syntax")
        if not run.passed and can_retry and not sandbox_broken:
            await ctx.send_message(FixRequest(source, by_layer, run.output))
            return

        await ctx.send_message(
            Verified(source.task, source.code, tests, run, source.round, uncovered_criteria(source.task, tests))
        )


class DocWriter(_Step):
    def __init__(self, role: str, name: str, language: str, team: Team, project: Path, progress: Progress) -> None:
        super().__init__(role, team, project, progress)
        self.doc_name = name
        self.language = language

    @handler
    async def write_doc(self, result: Verified, ctx: WorkflowContext[DocBundle]) -> None:
        self.progress(f"{self.id}: writing the {self.doc_name} document")
        prompt = (
            f"Write the document in {LANGUAGES[self.language]}.\n\nTask document:\n{result.task}\n\n"
            f"Code:\n{fp.render(result.code)}"
        )
        if self.id == "tech_docs":
            prompt += f"\n\nTests:\n{fp.render(result.tests)}\n\nTest result:\n{result.run.output}"
        text = fp.clean_answer(await self.team.ask(self.id, prompt))
        fp.write_files(self.project, {f"docs/{self.language}/{self.doc_name}.md": text + "\n"})
        await ctx.send_message(DocBundle(self.doc_name, text, result))


class Translator(_Step):
    def __init__(self, settings: Settings, team: Team, project: Path, progress: Progress) -> None:
        super().__init__("translator", team, project, progress)
        self.settings = settings

    @handler
    async def translate(self, docs: list[DocBundle], ctx: WorkflowContext[None, JobResult]) -> None:
        for language in self.settings.translate_to:
            if language == self.settings.doc_language:
                continue
            for doc in docs:
                self.progress(f"translator: {doc.name} -> {LANGUAGES[language]}")
                prompt = f"Target language: {LANGUAGES[language]}\n\nDocument:\n{doc.text}"
                text = fp.clean_answer(await self.team.ask("translator", prompt))
                fp.write_files(self.project, {f"docs/{language}/{doc.name}.md": text + "\n"})

        result = docs[0].source
        status = "not_executed" if not result.run.executed else "passed"
        if not result.run.passed:
            status = "tests_failed"
        job = JobResult(status, result.rounds, self.team.meter.used, result.uncovered)
        (self.project.parent / "report.txt").write_text(_report(job, result.run), encoding="utf-8")
        await ctx.yield_output(job)


def _report(job: JobResult, run: TestRun) -> str:
    return (
        f"Status: {job.status}\nFix rounds: {job.rounds}\nTokens used: {job.tokens}\n"
        f"Acceptance criteria without a named test: {', '.join(job.uncovered) or 'none'}\n\n"
        f"Test output:\n{run.output}\n"
    )


def build_workflow(
    settings: Settings, client_factory: ClientFactory, job_dir: Path, progress: Progress, meter: Meter
) -> Workflow:
    project = job_dir / "project"
    project.mkdir(parents=True, exist_ok=True)
    team = Team(settings, client_factory, meter)
    common = (team, project, progress)

    analyst = Analyst("analyst", *common)
    coder = Coder("coder", *common)
    testers = [Tester(layer, *common) for layer in LAYERS]
    verifier = Verifier(settings, *common)
    writers = [
        DocWriter("user_docs", "user-guide", settings.doc_language, *common),
        DocWriter("tech_docs", "technical", settings.doc_language, *common),
    ]
    translator = Translator(settings, *common)

    return (
        WorkflowBuilder(name="devfactory", start_executor=analyst, output_from=[translator])
        .add_edge(analyst, coder)
        .add_fan_out_edges(coder, testers)
        .add_fan_in_edges(testers, verifier)
        .add_edge(verifier, coder)  # receives FixRequest only
        .add_fan_out_edges(verifier, writers)  # receive Verified only
        .add_fan_in_edges(writers, translator)
        .build()
    )


async def run_job(
    prompt: str,
    settings: Settings,
    client_factory: ClientFactory,
    job_dir: Path,
    progress: Progress,
    meter: Meter | None = None,
) -> JobResult:
    meter = meter or Meter(settings.max_tokens_per_job)
    workflow = build_workflow(settings, client_factory, job_dir, progress, meter)
    events = await workflow.run(JobRequest(prompt))
    outputs = events.get_outputs()
    if not outputs:
        raise RuntimeError("The workflow ended without a result.")
    return outputs[-1]

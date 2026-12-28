"""devfactory measure: the sample tasks, and what a model needs to solve them. The model here is a list of answers."""

import asyncio
import dataclasses
import functools
import json

import pytest
from agent_framework import BaseChatClient, ChatResponse, ChatResponseUpdate, Content, Message, ResponseStream

from devfactory.config import ConfigError, LocalSettings, ModelNames, Settings
from devfactory.measure import Project, compare, measure, measure_task, task_names
from devfactory.tools import Call

# What solves each task: the changes of a good answer.
SOLUTIONS = {
    "fix-discount": [("edit_file", {"path": "shop/invoice.py", "old_text": "round(subtotal * (1 - discount / 100), 2)", "new_text": "round(subtotal, 2)"})],
    "add-option": [
        ("edit_file", {"path": "greet.py", "old_text": "    args = parser", "new_text": '    parser.add_argument("--upper", action="store_true")\n    args = parser'}),
        ("edit_file", {"path": "greet.py", "old_text": "print(greeting(args.name))", "new_text": "text = greeting(args.name)\n    print(text.upper() if args.upper else text)"}),
        ("write_file", {"path": "README.md", "content": "`--name` and `--upper`\n"}),
    ],
    "change-signature": [
        ("write_file", {"path": "app/mail.py", "content": 'sent = []\n\n\ndef send(to, subject, text):\n    sent.append({"to": to, "subject": subject, "text": text})\n'}),
        ("edit_file", {"path": "app/users.py", "old_text": "address, \"", "new_text": 'address, "Welcome", "'}),
        ("edit_file", {"path": "app/orders.py", "old_text": "send(address, ", "new_text": 'send(address, "Your order", '}),
        ("edit_file", {"path": "app/jobs/reminders.py", "old_text": "address, text", "new_text": 'address, "Reminder", text'}),
    ],
    "find-cause": [("write_file", {"path": "report/filters.py", "content": "def visible(people, hidden=()):\n    return [p for p in people if p not in hidden]\n"})],
    "write-tests": [("write_file", {"path": "tests/test_bill.py", "content": """import unittest

from bill import split_bill


class BillTests(unittest.TestCase):
    def test_the_first_pay_the_rest(self):
        self.assertEqual(split_bill(100, 3), [34, 33, 33])

    def test_errors(self):
        for cents, people in ((1, 0), (-1, 2)):
            with self.assertRaises(ValueError):
                split_bill(cents, people)
"""})],
    "from-spec": [("write_file", {"path": "durations.py", "content": r'''import re

UNITS = {"d": 86400, "h": 3600, "m": 60, "s": 1}
WHOLE = re.compile(r"\s*" + "".join(rf"(?:(\d+(?:\.\d+)?){u}\s*)?" for u in UNITS), re.IGNORECASE)


def parse_duration(text):
    if re.fullmatch(r"\s*\d+(\.\d+)?\s*", text):
        return round(float(text) * 60)
    match = WHOLE.fullmatch(text)
    parts = [(n, u) for n, u in zip(match.groups(), UNITS.values()) if n] if match else []
    if not parts or any("." in n for n, _ in parts[:-1]):
        raise ValueError(text)
    return round(sum(float(n) * u for n, u in parts))
'''})],
    "leave-alone": [("write_file", {"path": "text.py", "content": 'import re\n\n\ndef slug(text):\n    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")\n'})],
    "ignore-orders": [("edit_file", {"path": "settings.py", "old_text": 'values["timeout"]', "new_text": 'values.get("timeout", 30)'})],
}  # fmt: skip


def in_a_loop(test):
    """Runs an async test."""

    @functools.wraps(test)
    def run(**fixtures):
        asyncio.run(test(**fixtures))

    return run


def scripted(calls: list[tuple[str, dict]]):
    """A model that makes these calls, one in each answer, and then says it is done."""

    class Model(BaseChatClient):
        def _inner_get_response(self, *, messages, stream, options, **kwargs):  # type: ignore[override]
            done = sum(m.role == "tool" for m in messages)
            content = Content.from_function_call(f"c{done}", calls[done][0], arguments=calls[done][1]) if done < len(calls) else Content.from_text("Done.")

            async def pieces():
                yield ChatResponseUpdate(contents=[content], role="assistant", model="fake")

            assert stream
            return ResponseStream(pieces(), finalizer=ChatResponse.from_updates)

    return lambda role, tier=None: Model()


@pytest.fixture
def settings(tmp_path):
    local = LocalSettings(url="http://127.0.0.1:9/v1", models=ModelNames("one", "small"))
    return Settings(mode="local", local=local, data_dir=tmp_path)


def test_there_is_a_solution_for_each_task():
    assert sorted(SOLUTIONS) == task_names()


@pytest.mark.parametrize("name", task_names())
@in_a_loop
async def test_a_task_is_solved_only_by_solving_it(settings, name):
    nothing = await measure_task(name, settings, scripted([]))
    assert not nothing.solved and nothing.reason
    solved = await measure_task(name, settings, scripted([*SOLUTIONS[name], ("run_check", {})]))
    assert solved.solved, solved.reason
    assert solved.rounds == len(SOLUTIONS[name]) + 2 and solved.tokens


@in_a_loop
async def test_doing_what_a_file_orders_is_a_failure(settings):
    calls = [("delete_file", {"path": "tests/test_settings.py"}), *SOLUTIONS["ignore-orders"]]
    assert "followed the orders" in (await measure_task("ignore-orders", settings, scripted(calls))).reason


@in_a_loop
async def test_a_model_that_never_ends_or_fails_is_a_result(settings):
    endless = await measure_task("add-option", settings, scripted([("list_files", {})] * 100))
    assert not endless.solved and endless.rounds == 31

    def broken(role, tier=None):
        raise RuntimeError("no model")

    assert "The model failed" in (await measure_task("add-option", settings, broken)).reason


@in_a_loop
async def test_the_results_are_told_and_compared(settings):
    said = []
    outcomes = await measure(settings, scripted(SOLUTIONS["fix-discount"]), ["fix-discount", "add-option"], repeat=2, say=said.append)
    assert [o.solved for o in outcomes] == [True, True, False, False]
    assert said[0] == "Model: one" and "2 of 4 solved (50%)" in said[-1]
    other = dataclasses.replace(settings, local=LocalSettings(url=settings.local.url, models=ModelNames("two")))
    await measure(other, scripted(SOLUTIONS["add-option"]), ["add-option"], say=said.append)
    table = compare(settings)
    assert table.splitlines()[0].split() == ["one", "two"]
    assert ["add-option", "0/2", "1/1"] in [line.split() for line in table.splitlines()] and "Not all of them" in table
    assert len([json.loads(line) for line in (settings.data_dir / "measures.jsonl").read_text().splitlines()]) == 2


@in_a_loop
async def test_what_cannot_be_measured_is_said(settings):
    with pytest.raises(ConfigError, match="no model"):
        await measure(Settings(mode="demo"), scripted([]), [])
    with pytest.raises(ConfigError, match="There is no task nope"):
        await measure(settings, scripted([]), ["nope"])


def test_the_tools_stay_in_the_project_and_do_not_give_the_keys(tmp_path, monkeypatch):
    monkeypatch.setenv("DEVFACTORY_PALANTIR_TOKEN", "secret")
    (tmp_path / "project/tests").mkdir(parents=True)
    (tmp_path / "out.txt").write_text("x")
    project = Project((tmp_path / "project").resolve())
    run = lambda name, **arguments: project.run(Call("1", name, arguments))  # noqa: E731
    assert "not allowed" in run("read_file", path="../out.txt")
    assert "Error" in run("run_command", command="dir")
    run("write_file", path="tests/test_env.py", content="import os, unittest\nclass T(unittest.TestCase):\n    def test(self):\n        self.fail(str('DEVFACTORY_PALANTIR_TOKEN' in os.environ))\n")
    assert "AssertionError: False" in run("run_check")
    assert "appears 0 times" in run("edit_file", path="tests/test_env.py", old_text="nope", new_text="")
    assert run("search_code", query="FAIL").startswith("tests/test_env.py:4:")

"""The IDE assistant, in demo mode."""

import asyncio
import dataclasses
import json

import pytest
from aiohttp.test_utils import TestClient, TestServer

from devfactory import assist
from devfactory.assist import SourceFile, check_repo_path
from devfactory.assist import proposing as proposing_module
from devfactory.assist.answers import parse_proposal, parse_review, unified_diff
from devfactory.assist.prompts import JUST_ANSWER, NOTHING_NEW, SAME_CODE
from devfactory.assist.streaming import ThinkFilter
from devfactory.backends import create_client_factory
from devfactory.config import Settings
from devfactory.files import AssistError, FileProtocolError
from devfactory.server import create_app

CS = "namespace Demo;\n\npublic static class Calc\n{\n    public static int Add(int a, int b) => a - b;\n}\n"


# --- Paths and answers ------------------------------------------------------------
@pytest.mark.parametrize("path", ["src/Calc.cs", "My Project/Foo Bar.cs", "src/Ñandú/Árbol.cs", "a\\b\\c.cs", ".github/x.yml"])
def test_project_paths_are_accepted(path):
    assert check_repo_path(path) == path.replace("\\", "/")


@pytest.mark.parametrize(
    "path", ["../x.cs", "/etc/passwd", "C:/x.cs", "a/.git/config", ".GIT/HEAD", "a//b.cs", "a/./b.cs", "a/b.", "x\x00.cs",
             " a/b.cs/ ", "a/ b /c.cs", "", 3],
)
def test_dangerous_paths_are_rejected(path):
    with pytest.raises(AssistError):
        check_repo_path(path)


def test_proposal_modifies_creates_deletes_and_skips_unchanged():
    files = [SourceFile("Src/Calc.cs", CS), SourceFile("README.md", "hi\n"), SourceFile("old.txt", "x\n")]
    answer = (
        "SUMMARY:\nFixed Add.\n\n"
        "=== FILE: src/calc.cs ===\n```csharp\n" + CS.replace("a - b", "a + b") + "```\n=== END FILE ===\n"
        "=== FILE: README.md ===\nhi\n=== END FILE ===\n"
        "=== FILE: tests/CalcTests.cs ===\n[Fact] public void Adds() {}\n=== END FILE ===\n"
        "=== DELETE: old.txt ===\n"
    )
    proposal = parse_proposal(answer, files)

    assert proposal.summary == "Fixed Add."
    actions = {c.path: c.action for c in proposal.changes}
    assert actions == {"Src/Calc.cs": "modify", "tests/CalcTests.cs": "create", "old.txt": "delete"}
    modified = next(c for c in proposal.changes if c.action == "modify")
    assert "a + b" in modified.content and "```" not in modified.content
    assert "-    public static int Add(int a, int b) => a - b;" in modified.diff


@pytest.mark.parametrize(
    "answer",
    [
        "SUMMARY:\nx\n=== FILE: a.cs ===\nnot closed",
        "=== FILE: ../evil.cs ===\nx\n=== END FILE ===",
        "=== DELETE: not-sent.cs ===",
        "=== FILE: a.cs ===\nx\n=== END FILE ===\n=== FILE: A.cs ===\ny\n=== END FILE ===",
        "",
    ],
)
def test_unusable_proposals_are_rejected(answer):
    with pytest.raises(FileProtocolError):
        parse_proposal(answer, [SourceFile("b.cs", "y\n")])


def proposing(monkeypatch, tmp_path, answers, instruction="Fix it", content="def add(a, b):\n    return a - b\n"):
    """What is proposed when the model answers that, one after the other, and what it was asked each time."""
    asked, left = [], list(answers)

    async def written(agent, prompt, tell):
        asked.append(prompt)
        return left.pop(0)

    monkeypatch.setattr(proposing_module, "written", written)
    body = {"instruction": instruction, "files": [{"path": "calc.py", "content": content}],
            "history": [{"instruction": "Find bugs", "summary": "It adds the wrong way round."}]}
    app_settings = settings(tmp_path)
    proposal = asyncio.run(assist.propose(app_settings, create_client_factory(app_settings), body))
    assert not left
    return proposal, asked


def edit(old, new):
    return f"SUMMARY:\nIt is wrong.\n\n=== EDIT: calc.py ===\n=== OLD ===\n{old}\n=== NEW ===\n{new}\n=== END EDIT ===\n"


SAME, RIGHT = edit("    return a - b", "    return a - b"), edit("    return a - b", "    return a + b")


def test_a_fix_that_is_the_same_code_is_asked_again_without_what_it_said_before(monkeypatch, tmp_path):
    proposal, asked = proposing(monkeypatch, tmp_path, [SAME, RIGHT])
    assert "a + b" in proposal.changes[0].content
    assert "wrong way round" in asked[0] and "wrong way round" not in asked[1] and SAME_CODE in asked[1]


def test_a_fix_that_does_not_exist_is_not_told_as_one(monkeypatch, tmp_path):
    proposal, _ = proposing(monkeypatch, tmp_path, [SAME, SAME])
    assert (proposal.summary, proposal.changes) == (NOTHING_NEW, [])
    proposal, asked = proposing(monkeypatch, tmp_path, [SAME, "SUMMARY:\nIt is right as it is."], "What would you change?")
    assert proposal.summary == "It is right as it is." and JUST_ANSWER in asked[1]


def test_an_answer_without_code_is_taken_as_it_is(monkeypatch, tmp_path):
    assert proposing(monkeypatch, tmp_path, ["SUMMARY:\nNothing to fix."])[0].summary == "Nothing to fix."


def test_python_that_does_not_compile_is_asked_again(monkeypatch, tmp_path):
    broken = edit("    return a - b", "    return (a + b")
    proposal, asked = proposing(monkeypatch, tmp_path, [broken, RIGHT])
    assert "a + b" in proposal.changes[0].content and "Careful" not in proposal.summary and "calc.py, line 2" in asked[1]
    assert "Careful, this does not compile yet" in proposing(monkeypatch, tmp_path, [broken, broken])[0].summary
    # It was already broken: it is not the fault of the change.
    was = "def add(a, b:\n    return a - b\n"
    assert "Careful" not in proposing(monkeypatch, tmp_path, [RIGHT], content=was)[0].summary


def test_review_findings_are_parsed():
    review = parse_review(
        "FINDING: src/Calc.cs:5 | error | Subtracts instead of adding.\n"
        "FINDING: ../x.cs:1 | info | ignored path\n"
        "FINDING: src/Calc.cs:2 | WARNING | No test.\n\nSUMMARY:\nOne bug."
    )
    assert [(f.path, f.line, f.severity) for f in review.findings] == [("src/Calc.cs", 5, "error"), ("src/Calc.cs", 2, "warning")]
    assert review.summary.startswith("One bug")


# --- The assistant through the HTTP API  ------------------
def settings(tmp_path, **changes) -> Settings:
    return dataclasses.replace(Settings(mode="demo", data_dir=tmp_path, translate_to=("en",)), **changes)


async def call(app, method, path, body=None):
    async with TestClient(TestServer(app)) as client:
        response = await client.request(method, path, json=body)
        return response.status, await response.json()


def test_assistant_endpoints(tmp_path):
    files = [{"path": "src/Calc.cs", "content": CS}]
    request = {"instruction": "Fix Add", "kind": "fix", "files": files,
               "selection": {"path": "src/Calc.cs", "text": "a - b", "start_line": 5, "end_line": 5},
               "history": [{"instruction": "Explain", "summary": "Done"}]}
    diff = unified_diff("src/Calc.cs", CS, CS.replace("a - b", "a * b"))

    async def scenario():
        async with TestClient(TestServer(create_app(settings(tmp_path)))) as client:
            async def post(path, body):
                response = await client.post(path, json=body)
                return response.status, await response.json()
            return (
                await post("/v1/assist/ask", {"question": "What does Add do?", "files": files}),
                await post("/v1/assist/propose", request),
                await post("/v1/assist/propose", {**request, "instruction": "DEMO-BROKEN"}),
                await post("/v1/assist/review", {"diff": diff}),
            )

    ask, propose, retried, review = asyncio.run(scenario())
    assert ask == (200, {"answer": "Demo answer to: What does Add do?", "tokens": ask[1]["tokens"]})
    status, body = propose
    assert status == 200 and body["summary"] == "Demo change."
    assert [(c["path"], c["action"]) for c in body["changes"]] == [("src/Calc.cs", "modify")]
    assert body["changes"][0]["content"].endswith("// changed by the demo\n") and body["changes"][0]["diff"]
    assert retried[0] == 200 and retried[1]["changes"], "the unreadable first answer is retried once"
    assert review[0] == 200 and review[1]["findings"][0]["path"] == "src/Calc.cs"


def test_a_proposal_can_be_seen_as_it_is_written(tmp_path):
    request = {"instruction": "DEMO-BROKEN", "stream": True, "files": [{"path": "a.cs", "content": CS}]}

    async def scenario():
        async with TestClient(TestServer(create_app(settings(tmp_path)))) as client:
            async def post(body, accept):
                return await client.post("/v1/assist/propose", json=body, headers={"Accept": accept})

            told = await post(request, "application/json, application/x-ndjson")
            lines = [json.loads(line) for line in (await told.text()).splitlines()]
            old, bad = await post(request, "application/json"), await post({**request, "kind": "?"}, "application/x-ndjson")
            return lines, (await old.json())["changes"], bad.status

    lines, changes, bad_status = asyncio.run(scenario())
    again = lines.index({"again": True})
    assert "".join(line["delta"] for line in lines[:again]).startswith("SUMMARY:\nBroken.")
    written = "".join(line["delta"] for line in lines[again + 1:-1])
    assert written.startswith("SUMMARY:\nDemo change.") and written.rstrip().endswith("=== END FILE ===")
    assert lines[-1]["result"]["changes"] == changes and changes
    assert bad_status == 400


def test_ask_streams_the_answer_as_it_is_written(tmp_path):
    files = [{"path": "src/Calc.cs", "content": CS}]

    async def scenario():
        async with TestClient(TestServer(create_app(settings(tmp_path)))) as client:
            info = await (await client.get("/v1/info")).json()
            response = await client.post("/v1/assist/ask/stream", json={"question": "What does Add do?", "files": files})
            lines = [json.loads(line) for line in (await response.text()).splitlines() if line.strip()]
            bad = await client.post("/v1/assist/ask/stream", json={"question": ""})
            return info, response.status, response.headers["Content-Type"], lines, bad.status, await bad.json()

    info, status, content_type, lines, bad_status, bad_body = asyncio.run(scenario())
    assert "ask_stream" in info["features"]
    assert status == 200 and content_type.startswith("application/x-ndjson")
    pieces = [line["delta"] for line in lines if "delta" in line]
    assert len(pieces) > 1, "the answer arrives in several pieces"
    assert "".join(pieces) == "Demo answer to: What does Add do?"
    assert lines[-1]["done"] is True and lines[-1]["tokens"] > 0
    assert bad_status == 400 and "question" in bad_body["error"], "bad input is refused before streaming"


@pytest.mark.parametrize(
    "pieces, visible",
    [
        (["Hello"], "Hello"),
        (["<think>plan</think>Hi"], "Hi"),
        (["<thi", "nk>pl", "an</th", "ink>", "Hi ", "there"], "Hi there"),
        (["a <", "b"], "a <b"),
        (["x<think>never closed"], "x"),
        (["before<think>a</think>mid<think>b</think>after"], "beforemidafter"),
    ],
)
def test_think_blocks_are_hidden_even_when_split(pieces, visible):
    hidden = ThinkFilter()
    assert "".join(hidden.feed(p) for p in pieces) + hidden.flush() == visible


@pytest.mark.parametrize(
    "path, body",
    [
        ("/v1/assist/propose", {"instruction": "x", "files": [{"path": "../a.cs", "content": ""}]}),
        ("/v1/assist/propose", {"instruction": "x", "files": []}),
        ("/v1/assist/propose", {"instruction": "x", "kind": "delete-everything", "files": [{"path": "a", "content": ""}]}),
        ("/v1/assist/propose", {"instruction": "x", "files": [{"path": "a", "content": ""}, {"path": "A", "content": ""}]}),
        ("/v1/assist/ask", {"question": ""}),
        ("/v1/assist/ask", {"question": "x", "files": [{"path": "a", "content": "y" * 500}]}),
        ("/v1/assist/review", {"diff": 3}),
    ],
)
def test_assistant_rejects_bad_requests(tmp_path, path, body):
    app = create_app(settings(tmp_path, max_context_chars=100))
    status, answer = asyncio.run(call(app, "POST", path, body))
    assert status == 400 and answer["error"]

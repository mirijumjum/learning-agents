"""The IDE assistant and the per-user Foundry sign-in, against the mock model and a Foundry stand-in."""

import asyncio
import dataclasses
import json

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from devfactory import assist, foundry
from devfactory.assist import AssistError, SourceFile, check_repo_path, parse_proposal, parse_review
from devfactory.config import ConfigError, Settings
from devfactory.files import FileProtocolError
from devfactory.server import create_app

TOKEN = "s" * 32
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


def test_review_findings_are_parsed():
    review = parse_review(
        "FINDING: src/Calc.cs:5 | error | Subtracts instead of adding.\n"
        "FINDING: ../x.cs:1 | info | ignored path\n"
        "FINDING: src/Calc.cs:2 | WARNING | No test.\n\nSUMMARY:\nOne bug."
    )
    assert [(f.path, f.line, f.severity) for f in review.findings] == [("src/Calc.cs", 5, "error"), ("src/Calc.cs", 2, "warning")]
    assert review.summary.startswith("One bug")


# --- The assistant through the HTTP API (mock model, service mode) ------------------
def settings(tmp_path, **changes) -> Settings:
    return dataclasses.replace(Settings(provider="mock", data_dir=tmp_path, translate_to=("en",)), **changes)


async def call(app, method, path, body=None, token=None):
    async with TestClient(TestServer(app)) as client:
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        response = await client.request(method, path, json=body, headers=headers)
        return response.status, await response.json()


def test_assistant_endpoints(tmp_path):
    files = [{"path": "src/Calc.cs", "content": CS}]
    request = {"instruction": "Fix Add", "kind": "fix", "files": files,
               "selection": {"path": "src/Calc.cs", "text": "a - b", "start_line": 5, "end_line": 5},
               "history": [{"instruction": "Explain", "summary": "Done"}]}
    diff = assist.unified_diff("src/Calc.cs", CS, CS.replace("a - b", "a * b"))

    async def scenario():
        async with TestClient(TestServer(create_app(settings(tmp_path)))) as client:
            async def post(path, body):
                response = await client.post(path, json=body)
                return response.status, await response.json()
            return (
                await post("/v1/assist/ask", {"question": "What does Add do?", "files": files}),
                await post("/v1/assist/propose", request),
                await post("/v1/assist/propose", {**request, "instruction": "MOCK-BROKEN"}),
                await post("/v1/assist/review", {"diff": diff}),
            )

    ask, propose, retried, review = asyncio.run(scenario())
    assert ask == (200, {"answer": "Mock answer to: What does Add do?", "tokens": ask[1]["tokens"]})
    status, body = propose
    assert status == 200 and body["summary"] == "Mock change."
    assert [(c["path"], c["action"]) for c in body["changes"]] == [("src/Calc.cs", "modify")]
    assert body["changes"][0]["content"].endswith("// changed by mock\n") and body["changes"][0]["diff"]
    assert retried[0] == 200 and retried[1]["changes"], "the unreadable first answer is retried once"
    assert review[0] == 200 and review[1]["findings"][0]["path"] == "src/Calc.cs"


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
    assert "".join(pieces) == "Mock answer to: What does Add do?"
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
    hidden = assist.ThinkFilter()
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


# --- Per-user Foundry sign-in --------------------------------------------------------
USERS = {"ana-token": "ana", "luis-token": "luis"}


class FakeFoundry:
    """Foundry's "who am I" endpoint and its OpenAI-compatible proxy."""

    def __init__(self, delay: float = 0) -> None:
        self.delay = delay
        self.model_calls: list[str] = []

    async def whoami(self, request: web.Request) -> web.Response:
        user = USERS.get(request.headers.get("Authorization", "").removeprefix("Bearer "))
        return web.json_response({"username": user}) if user else web.json_response({}, status=401)

    async def chat(self, request: web.Request) -> web.Response:
        self.model_calls.append(request.headers.get("Authorization", ""))
        await asyncio.sleep(self.delay)
        body = await request.json()
        prompt = body["messages"][-1]["content"]
        path = prompt.split("=== FILE: ", 1)[1].split(" ===", 1)[0] if "=== FILE: " in prompt else "x.cs"
        answer = f"SUMMARY:\nok\n=== FILE: {path} ===\nchanged\n=== END FILE ==="
        return web.json_response({
            "id": "1", "object": "chat.completion", "created": 0, "model": body["model"],
            "choices": [{"index": 0, "message": {"role": "assistant", "content": answer}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        })

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/api/v2/admin/users/getCurrent", self.whoami),
                        web.post("/api/v2/llm/proxy/openai/v1/chat/completions", self.chat)])
        return app


def user_settings(tmp_path, url: str, **changes) -> Settings:
    return dataclasses.replace(
        Settings(provider="foundry", foundry_url=url, foundry_auth="user", foundry_api="openai",
                 model_strong="ri.language-model-service..language-model.x", data_dir=tmp_path, translate_to=("en",)),
        **changes,
    )


async def with_foundry(tmp_path, fake: FakeFoundry, scenario, **changes):
    async with TestServer(fake.app()) as foundry_server:
        url = str(foundry_server.make_url("")).rstrip("/")
        app = create_app(user_settings(tmp_path, url, **changes))
        async with TestClient(TestServer(app)) as client:
            return await scenario(client)


def headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_user_mode_uses_each_developers_own_token_and_keeps_no_secret(tmp_path, monkeypatch):
    for name in ("FOUNDRY_TOKEN", "FOUNDRY_CLIENT_ID", "FOUNDRY_CLIENT_SECRET"):
        monkeypatch.delenv(name, raising=False)
    fake = FakeFoundry()

    async def scenario(client):
        info = await (await client.get("/v1/info")).json()
        anonymous = await client.post("/v1/assist/ask", json={"question": "hi"})
        wrong = await client.get("/v1/whoami", headers=headers("stolen"))
        me = await (await client.get("/v1/whoami", headers=headers("ana-token"))).json()
        files = [{"path": "src/Calc.cs", "content": CS}]
        proposal = await client.post("/v1/assist/propose", headers=headers("luis-token"),
                                     json={"instruction": "Fix", "files": files})
        return info, anonymous.status, (await anonymous.json()), wrong.status, me, proposal.status, await proposal.json()

    info, anon_status, anon, wrong_status, me, status, proposal = asyncio.run(with_foundry(tmp_path, fake, scenario))

    assert info["auth"] == "user" and info["foundry"]["token_url"].endswith("/multipass/api/oauth2/token")
    assert (anon_status, anon["auth"]) == (401, "foundry")
    assert wrong_status == 401
    assert me == {"user": "ana", "auth": "foundry", "provider": "foundry",
                  "models": {"strong": "ri.language-model-service..language-model.x",
                             "fast": "ri.language-model-service..language-model.x"}}
    assert status == 200 and proposal["changes"][0]["content"] == "changed\n"
    assert fake.model_calls == ["Bearer luis-token"], "the model is called with the requesting user's token"


def test_user_jobs_keep_the_token_in_memory_and_are_private(tmp_path):
    fake = FakeFoundry(delay=30)  # the first model call hangs, so the job stays running

    async def scenario(client):
        created = await (await client.post("/v1/jobs", headers=headers("ana-token"), json={"prompt": "A calculator"})).json()
        job_id = created["id"]
        for _ in range(100):
            if fake.model_calls:
                break
            await asyncio.sleep(0.05)
        record = (tmp_path / "jobs" / job_id / "job.json").read_text(encoding="utf-8")
        own = await client.get(f"/v1/jobs/{job_id}", headers=headers("ana-token"))
        other = await client.get(f"/v1/jobs/{job_id}", headers=headers("luis-token"))
        listed = await (await client.get("/v1/jobs", headers=headers("luis-token"))).json()
        cancel = await client.post(f"/v1/jobs/{job_id}/cancel", headers=headers("ana-token"))
        for _ in range(100):
            state = await (await client.get(f"/v1/jobs/{job_id}", headers=headers("ana-token"))).json()
            if state["status"] == "cancelled":
                break
            await asyncio.sleep(0.05)
        return record, own.status, other.status, listed, cancel.status, state

    record, own, other, listed, cancel, state = asyncio.run(with_foundry(tmp_path, fake, scenario))

    assert "ana-token" not in record and json.loads(record)["user"] == "ana"
    assert (own, other, listed["jobs"]) == (200, 404, [])
    assert fake.model_calls[0] == "Bearer ana-token"
    assert cancel == 202 and state["status"] == "cancelled"


def test_restart_drops_queued_user_jobs(tmp_path):
    job_dir = tmp_path / "jobs" / ("a" * 32)
    job_dir.mkdir(parents=True)
    job = {"id": "a" * 32, "status": "queued", "created": "x", "user": "ana", "auth": "user",
           "prompt": "p", "languages": ["en"], "progress": []}
    (job_dir / "job.json").write_text(json.dumps(job), encoding="utf-8")

    async def scenario(client):
        await asyncio.sleep(0.1)
        return await (await client.get(f"/v1/jobs/{'a' * 32}", headers=headers("ana-token"))).json()

    state = asyncio.run(with_foundry(tmp_path, FakeFoundry(), scenario))
    assert state["status"] == "error" and "send it again" in state["error"]


def test_mixed_mode_tells_service_callers_from_users(tmp_path):
    async def scenario(client):
        service = await client.get("/v1/whoami", headers=headers(TOKEN))
        user = await client.get("/v1/whoami", headers=headers("ana-token"))
        return (await service.json())["user"], (await user.json())["user"]

    async def run():
        async with TestServer(FakeFoundry().app()) as foundry_server:
            url = str(foundry_server.make_url("")).rstrip("/")
            s = dataclasses.replace(user_settings(tmp_path, url), provider="mock", foundry_auth="mixed", api_token=TOKEN)
            async with TestClient(TestServer(create_app(s))) as client:
                return await scenario(client)

    assert asyncio.run(run()) == ("service", "ana")


def test_user_mode_beyond_localhost_must_check_tokens(tmp_path):
    base = user_settings(tmp_path, "https://x.palantirfoundry.com", host="0.0.0.0")
    base.check_server()  # no DevFactory API token needed: the Foundry sign-in is the authentication
    with pytest.raises(ConfigError, match="WHOAMI"):
        dataclasses.replace(base, foundry_whoami_path="").check_server()
    with pytest.raises(ConfigError, match="FOUNDRY_URL"):
        dataclasses.replace(base, foundry_url="http://x.palantirfoundry.com").check_server()


def test_user_check_caches_and_rejects():
    calls = []

    async def whoami(request):
        calls.append(1)
        token = request.headers["Authorization"].removeprefix("Bearer ")
        return web.json_response({"username": "ana"}) if token == "ok" else web.json_response({}, status=403)

    async def run():
        app = web.Application()
        app.add_routes([web.get("/me", whoami)])
        async with TestServer(app) as server:
            check = foundry.UserCheck(str(server.make_url("")).rstrip("/"), "/me")
            return [await check.user("ok"), await check.user("ok"), await check.user("bad")]

    assert asyncio.run(run()) == ["ana", "ana", None]
    assert len(calls) == 2

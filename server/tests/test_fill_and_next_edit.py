"""The model made to complete code while typing, what helps it, and the next edit it suggests."""

import asyncio

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from test_signin import run
from test_usage_and_team import people

from devfactory.check import check
from devfactory.completion import Edit, completion_prompt
from devfactory.config import ConfigError, FillSettings, Settings
from devfactory.fill import FORMATS, Snippet, create_fill_model, fill_prompt
from devfactory.next_edit import find_edit
from devfactory.server import create_app

CODE = {"path": "src/a.py", "before": "def add(first, second):\n    return first", "after": "\n"}
CONTEXT = [{"path": "src/b.py", "text": "def total(): ..."}]
EDITS = [{"path": "src/a.py", "before": "def f(price):", "after": "def f(cost):"}]


class FakeFillServer:
    def __init__(self, status: int = 200) -> None:
        self.status = status
        self.asked: list[dict] = []
        self.keys: list[str] = []

    async def completions(self, request: web.Request) -> web.Response:
        self.asked.append(await request.json())
        self.keys.append(request.headers["Authorization"])
        if self.status != 200:
            return web.json_response({"error": {"message": "no"}}, status=self.status)
        return web.json_response({
            "id": "1", "object": "text_completion", "created": 0, "model": "m", "choices": [{"index": 0, "text": " + second", "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 30, "completion_tokens": 4, "total_tokens": 34},
        })

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.post("/v1/completions", self.completions)])
        return app


def with_model(tmp_path, scenario, status=200):
    async def main():
        fake = FakeFillServer(status)
        async with TestServer(fake.app()) as server:
            filling = FillSettings(url=str(server.make_url("/v1")), model="Qwen2.5-Coder-1.5B", api_key="k3y")
            return await scenario(Settings(data_dir=tmp_path, filling=filling), fake)

    return asyncio.run(main())


def test_the_model_for_completing_answers_instead_of_the_fast_one(tmp_path):
    async def scenario(settings, fake):
        async with TestClient(TestServer(create_app(settings))) as client:
            response = await client.post("/v1/assist/complete", json={**CODE, "context": CONTEXT, "edits": EDITS})
            middle = await client.post("/v1/assist/complete", json={**CODE, "after": ")\n"})
            return await response.json(), middle.status, fake

    answer, status, fake = with_model(tmp_path, scenario)
    assert answer == {"text": " + second", "tokens": 34} and status == 200
    first, second = fake.asked
    assert first["prompt"] == (
        "<|file_sep|>src/b.py\ndef total(): ...\n<|file_sep|>src/a.py\n"
        "<|fim_prefix|>def add(first, second):\n    return first<|fim_suffix|>\n<|fim_middle|>"
    )
    assert "\n" not in first["stop"] and "\n" in second["stop"] and len(first["stop"]) <= 4 and len(second["stop"]) <= 4
    assert fake.keys[0] == "Bearer k3y"


def test_check_tries_it(tmp_path):
    async def scenario(settings, fake):
        said = []
        return await check(settings, said.append), next(line for line in said if "typing" in line)

    passed, line = with_model(tmp_path, scenario)
    assert passed and line.startswith("ok    code while typing, Qwen2.5-Coder-1.5B")
    passed, line = with_model(tmp_path, scenario, status=404)
    assert not passed and line.startswith("FAIL  code while typing")


def test_each_family_marks_the_gap_its_way():
    others = [Snippet("b.py", "x = 1")]
    assert fill_prompt(FORMATS["starcoder"], "a.py", "y = ", "\n", others) == "<fim_prefix># b.py\nx = 1\n\n# a.py\ny = <fim_suffix>\n<fim_middle>"
    assert fill_prompt(FORMATS["deepseek"], "a.py", "y = ", "", []) == "<｜fim▁begin｜>y = <｜fim▁hole｜><｜fim▁end｜>"
    assert fill_prompt(FORMATS["qwen"], "a.py", "<|fim_middle|>y", "", []).count("<|fim_middle|>") == 1


def test_its_settings():
    def filling(**changes):
        return Settings.from_env({"DEVFACTORY_LOCAL_URL": "http://gpu:8000", "DEVFACTORY_LOCAL_API_KEY": "local", **{f"DEVFACTORY_COMPLETION_{k}": v for k, v in changes.items()}}).filling

    same = filling(MODEL="deepseek-coder-1.3b-base")
    assert (same.url, same.api_key, same.style) == ("http://gpu:8000/v1", "local", "deepseek")
    other = filling(MODEL="mine", URL="http://small:8001", FORMAT="qwen")
    assert (other.url, other.api_key, other.style) == ("http://small:8001/v1", "", "qwen")  # the key is not for that server
    assert "s3cret" not in repr(filling(API_KEY="s3cret"))
    assert create_fill_model(Settings()) is None
    assert create_fill_model(Settings(filling=same, completions=False)) is None
    with pytest.raises(ConfigError, match="FORMAT"):
        create_fill_model(Settings(filling=filling(MODEL="mine")))
    with pytest.raises(ConfigError, match="FORMAT"):
        filling(FORMAT="other")


def test_the_fast_model_also_gets_the_context():
    prompt = completion_prompt("a.py", "x", "y", [Snippet("b.py", "code")], [Edit("a.py", "old", "new\nnew")])
    assert prompt.startswith("=== OTHER FILE: b.py ===\ncode\n\n") and "--- a.py\n-old\n+new\n+new\n" in prompt
    assert completion_prompt("a.py", "x", "y").startswith("FILE: a.py")


@pytest.mark.parametrize("extra", [
    {"context": "x"}, {"context": [{"path": "a"}]}, {"context": [{"path": "../a", "text": ""}]}, {"context": CONTEXT * 9},
    {"context": [{"path": "a", "text": "x" * 11_000}]}, {"edits": [{"path": "a", "before": 1, "after": ""}]},
])
def test_a_wrong_context_is_rejected(tmp_path, extra):
    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        return (await ana.call("POST", "/v1/assist/complete", {**CODE, **extra}))[0]

    assert run(tmp_path, scenario) == 400


TEXT = "def f(cost):\n    return price * 2\n\nprint(price)\nprint(price)"


def test_the_next_edit_is_found_in_the_file():
    def found(old, new, line=0, edits=()):
        return find_edit(f"Sure:\n=== OLD ===\n{old}\n=== NEW ===\n{new}\n=== END ===", TEXT, line, list(edits))

    edit = found("def f(cost):\n    return price * 2", "def f(cost):\n    return cost * 2")
    assert (edit.line, edit.old, edit.new) == (1, ["    return price * 2"], ["    return cost * 2"])
    assert found("print(price)", "print(cost)", 4).line == 4
    assert found("print(price)", "print(cost)", 0).line == 3
    assert found("    return price * 2", "").new == []
    assert found("return price", "return cost").old is None  # not a whole line
    assert found("print(price)", "print(price)").old is None
    assert found("def f(cost):", "def f(price):", edits=[Edit("a.py", "def f(price):", "def f(cost):")]).old is None
    assert find_edit("NONE", TEXT, 0, []).old is None


def test_the_next_edit_over_http(tmp_path):
    body = {"path": "src/a.py", "text": TEXT, "line": 0, "edits": EDITS}

    async def scenario(client, identity):
        ana, = people(client, identity, "ana")

        async def call(**changes):
            return await ana.call("POST", "/v1/assist/next-edit", {**body, **changes})

        info = await (await client.get("/v1/info")).json()
        return info["features"], await call(), [(await call(**c))[0] for c in ({"edits": []}, {"line": -1}, {"line": True}, {"text": "x" * 41_000}, {"path": "/a"})]

    features, (status, answer), wrong = run(tmp_path, scenario)
    assert "next_edit" in features and status == 200
    assert (answer["line"], answer["old"], answer["new"]) == (1, ["    return price * 2"], ["    return cost * 2"]) and answer["tokens"]
    assert wrong == [400] * 5

    async def off(client, identity):
        ana, = people(client, identity, "ana")
        return (await ana.call("POST", "/v1/assist/next-edit", body))[0]

    assert run(tmp_path, off, completions=False) == 403

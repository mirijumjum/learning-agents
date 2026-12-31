"""The tools that look at the project: the server asks for them, the IDE runs them and sends what it found."""

import asyncio
import base64
import json
from dataclasses import replace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from devfactory.agents import load_instructions
from devfactory.check import TOOL_CODE, check
from devfactory.config import LocalSettings, ModelNames, PalantirSettings, Settings
from devfactory.server import create_app
from devfactory.tools import ACTING, READING

CALL = {"id": "c1", "name": "search_code", "arguments": {"query": "Add"}}
STEP = {"text": "", "calls": [CALL], "results": [{"id": "c1", "text": "src/Calc.cs:5: Add"}]}
FILES = [{"path": "a.cs", "content": "x\n"}]


class FakeModel:
    """Speaks the OpenAI and the Anthropic API. Asks for two tools at once, and answers when it has the results."""

    def __init__(self, takes_tools: bool = True) -> None:
        self.takes_tools = takes_tools
        self.requests: list[dict] = []

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([
            web.post("/v1/chat/completions", self.openai),
            web.post("/api/v2/llm/proxy/anthropic/v1/messages", self.anthropic),
        ])
        return app

    async def openai(self, request: web.Request) -> web.StreamResponse:
        body = await request.json()
        self.requests.append(body)
        if body.get("tools") and not self.takes_tools:
            return web.json_response({"error": {"message": f"{body['model']} does not support tools"}}, status=400)
        ready = not body.get("tools") or body["messages"][-1]["role"] == "tool"
        calls = [
            {"index": i, "id": f"c{i}", "type": "function", "function": {"name": name, "arguments": arguments}}
            for i, (name, arguments) in enumerate([("search_code", '{"query": "Add"}'), ("read_file", '{"path": ')])
        ]
        message = {"role": "assistant", "content": "Done"} if ready else {"role": "assistant", "content": None, "tool_calls": calls}
        return await self.answer(request, body, message, "stop" if ready else "tool_calls")

    @staticmethod
    async def answer(request: web.Request, body: dict, message: dict, reason: str) -> web.StreamResponse:
        common = {"id": "1", "created": 0, "model": body["model"]}
        if not body.get("stream"):
            choice = {"index": 0, "message": message, "finish_reason": reason}
            return web.json_response({**common, "object": "chat.completion", "choices": [choice]})
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        for delta, end in ((message, None), ({}, reason)):
            chunk = {**common, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": delta, "finish_reason": end}]}
            await response.write(f"data: {json.dumps(chunk)}\n\n".encode())
        await response.write(b"data: [DONE]\n\n")
        return response

    async def anthropic(self, request: web.Request) -> web.Response:
        body = await request.json()
        self.requests.append(body)
        last = body["messages"][-1]["content"]
        ready = isinstance(last, list) and any(part["type"] == "tool_result" for part in last)
        content = [{"type": "text", "text": "SUMMARY:\nDone"}] if ready else [
            {"type": "tool_use", "id": f"t{i}", "name": "search_code", "input": {"query": q}} for i, q in enumerate(("Add", "Sub"))
        ]
        return web.json_response({
            "id": "m", "type": "message", "role": "assistant", "model": body["model"], "content": content,
            "stop_reason": "end_turn" if ready else "tool_use", "stop_sequence": None,
            "usage": {"input_tokens": 3, "output_tokens": 1},
        })


async def post(settings: Settings, path: str, body: dict):
    async with TestClient(TestServer(create_app(settings))) as client:
        response = await client.post(path, json=body)
        text = await response.text()
        return response.status, [json.loads(line) for line in text.splitlines()] if "stream" in path else json.loads(text)


def with_model(scenario, fake: FakeModel, tmp_path, mode: str = "local"):
    async def main():
        async with TestServer(fake.app()) as server:
            url = str(server.make_url("")).rstrip("/")
            models = ModelNames("m")
            return await scenario(Settings(
                mode=mode, data_dir=tmp_path,
                local=LocalSettings(url=f"{url}/v1", models=models),
                palantir=PalantirSettings(url=url, api="anthropic", models=models, token="t"),
            ))

    return asyncio.run(main())


def answered(calls: list[dict]) -> dict:
    return {"text": "", "calls": calls, "results": [{"id": c["id"], "text": f"result of {c['id']}"} for c in calls]}


@pytest.mark.parametrize("path, key", [("/v1/assist/ask/stream", "question"), ("/v1/assist/propose", "instruction")])
def test_the_calls_go_to_the_ide_and_the_results_back_to_the_model(tmp_path, path, key):
    fake = FakeModel()
    body = {key: "hi", "tools": ["search_code", "read_file", "unknown"]}

    async def scenario(settings):
        _, first = await post(settings, path, body)
        first = first[-1] if isinstance(first, list) else first
        return first, await post(settings, path, {**body, "steps": [answered(first["calls"])]})

    first, (status, final) = with_model(scenario, fake, tmp_path)
    assert first["calls"] == [
        {"id": "c0", "name": "search_code", "arguments": {"query": "Add"}},
        {"id": "c1", "name": "read_file", "arguments": {}},  # the model wrote broken JSON: the IDE will say what is missing
    ]
    assert first["tokens"] > 0
    assert status == 200 and "Done" in json.dumps(final)

    asked, told = fake.requests
    assert [tool["function"]["name"] for tool in asked["tools"]] == ["search_code", "read_file"]
    assert load_instructions("assist_tools")[:40] in json.dumps(asked["messages"][0])
    assert [m["role"] for m in told["messages"]] == ["system", "user", "assistant", "tool", "tool"]
    assert [(m["tool_call_id"], m["content"]) for m in told["messages"][3:]] == [("c0", "result of c0"), ("c1", "result of c1")]


def test_it_works_with_claude_models_too(tmp_path):
    pytest.importorskip("agent_framework.anthropic")
    fake = FakeModel()
    body = {"instruction": "hi", "tools": ["search_code"]}

    async def scenario(settings):
        _, first = await post(settings, "/v1/assist/propose", body)
        return first, await post(settings, "/v1/assist/propose", {**body, "steps": [answered(first["calls"])], "last": True})

    first, (status, final) = with_model(scenario, fake, tmp_path, "palantir")
    assert [c["arguments"]["query"] for c in first["calls"]] == ["Add", "Sub"]
    assert status == 200 and final["calls"] == []
    told = fake.requests[1]
    assert told["tool_choice"]["type"] == "none"
    results = [part for part in told["messages"][-1]["content"] if part["type"] == "tool_result"]
    assert [part["tool_use_id"] for part in results] == ["t0", "t1"], "both in the message after the calls"


@pytest.mark.parametrize("path, key", [("/v1/assist/ask/stream", "question")])
def test_a_model_that_does_not_take_tools_answers_without_them(tmp_path, path, key):
    fake = FakeModel(takes_tools=False)

    async def scenario(settings):
        return [await post(settings, path, {key: "hi", "tools": ["search_code"]}) for _ in range(2)]

    for status, lines in with_model(scenario, fake, tmp_path):
        assert status == 200 and lines[0] == {"delta": "Done"} and lines[-1]["done"]
    assert [bool(r.get("tools")) for r in fake.requests] == [True, False, False], "it is only tried once"


class CheckedModel(FakeModel):
    """Answers `devfactory check` as models do, well or badly. `arguments` None: it writes the call as text."""

    def __init__(self, arguments: str | None, final: str = TOOL_CODE, text: str = '<tool_call>{"name": "read_file"}') -> None:
        super().__init__()
        self.arguments, self.final, self.text = arguments, final, text

    async def openai(self, request: web.Request) -> web.StreamResponse:
        body = await request.json()
        if not body.get("tools"):
            message = {"content": "ready"}
        elif body["messages"][-1]["role"] == "tool":
            message = {"content": self.final}
        elif self.arguments is None:
            message = {"content": self.text}
        else:
            function = {"name": "read_file", "arguments": self.arguments}
            message = {"content": None, "tool_calls": [{"index": 0, "id": "c", "type": "function", "function": function}]}
        return await self.answer(request, body, {"role": "assistant", **message}, "tool_calls" if "tool_calls" in message else "stop")


class BrokenWithTools(FakeModel):
    async def openai(self, request: web.Request) -> web.StreamResponse:
        if (await request.json()).get("tools"):
            return web.json_response({"error": {"message": "out of memory"}}, status=400)
        return await super().openai(request)


GOOD = '{"path": "notes/code.txt"}'


@pytest.mark.parametrize("fake, passes, says", [
    (CheckedModel(GOOD), True, "ok    tools: the model can look"),
    (CheckedModel(GOOD, final="I do not know"), True, "WARN  tools: the model asks for them but ignores"),
    (CheckedModel('{"path": '), True, "WARN  tools: the model asks for them wrongly"),
    (CheckedModel(None), True, "WARN  tools: the model asks for them as plain text"),
    (CheckedModel(None, text="<think>read_file?</think>No idea"), True, "WARN  tools: the model takes them but did not use"),
    (FakeModel(takes_tools=False), True, "WARN  tools: the model or its server does not take them"),
    (BrokenWithTools(), False, "FAIL  tools: "),
])
def test_check_says_whether_the_model_can_use_them(tmp_path, fake, passes, says):
    lines: list[str] = []
    passed = with_model(lambda settings: check(settings, lines.append), fake, tmp_path)
    assert passed is passes
    assert lines[-1].startswith(says), lines


def test_check_does_not_try_them_when_they_are_not_used(tmp_path):
    for settings in (Settings(data_dir=tmp_path), Settings(data_dir=tmp_path, tools=False)):
        lines: list[str] = []
        assert asyncio.run(check(settings, lines.append))
        assert [line for line in lines if "tools:" in line][0].startswith("--")


def test_the_demo_shows_how_it_works(tmp_path):
    settings = Settings(data_dir=tmp_path)
    body = {"question": "Where is Calculator used?", "tools": ["search_code"]}
    _, lines = asyncio.run(post(settings, "/v1/assist/ask/stream", body))
    assert lines[0]["calls"][0]["arguments"] == {"query": "Calculator"}
    _, lines = asyncio.run(post(settings, "/v1/assist/ask/stream", {**body, "steps": [answered(lines[0]["calls"])]}))
    assert lines[-1]["done"]


def test_a_file_read_with_the_tools_can_be_changed(tmp_path):
    block = "=== FILE: src/b.cs ===\nold\n=== END FILE ==="
    body = {
        "instruction": "DEMO-READ src/b.cs", "tools": ["read_file"], "files": FILES,
        "steps": [{"calls": [CALL], "results": [{"id": "c1", "text": block}]}],
        "opened": [{"path": "src/b.cs", "content": "old\n"}, FILES[0]],
    }
    status, proposal = asyncio.run(post(Settings(data_dir=tmp_path), "/v1/assist/propose", body))
    assert status == 200
    assert [(c["path"], c["action"]) for c in proposal["changes"]] == [("src/b.cs", "modify")]


@pytest.mark.parametrize("changes", [
    {"tools": "read_file"},
    {"tools": [3]},
    {"tools": [], "steps": [STEP]},
    {"steps": {}},
    {"steps": [STEP] * 121},
    {"steps": [{"calls": [CALL]}]},
    {"steps": [{"calls": [CALL], "results": []}]},
    {"steps": [{"calls": [], "results": []}]},
    {"steps": [{**STEP, "calls": [{**CALL, "arguments": "x"}]}]},
    {"steps": [{**STEP, "results": [{"id": "c1", "text": "x" * 400_001}]}]},
])
def test_bad_steps_are_rejected(tmp_path, changes):
    body = {"question": "q", "tools": ["search_code"], **changes}
    assert asyncio.run(post(Settings(data_dir=tmp_path), "/v1/assist/ask/stream", body))[0] == 400


def test_the_server_can_switch_them_off(tmp_path):
    async def info(settings):
        async with TestClient(TestServer(create_app(settings))) as client:
            return await (await client.get("/v1/info")).json()

    assert "tools" in asyncio.run(info(Settings(data_dir=tmp_path)))["features"]
    off = Settings.from_env({"DEVFACTORY_TOOLS": "false", "DEVFACTORY_DATA_DIR": str(tmp_path)})
    assert "tools" not in asyncio.run(info(off))["features"]
    _, lines = asyncio.run(post(off, "/v1/assist/ask/stream", {"question": "q", "tools": ["search_code"]}))
    assert lines[-1]["done"]


AGENT = "/v1/assist/agent/stream"


def test_the_agent_has_tools_that_act_and_the_ones_the_ide_brings(tmp_path):
    fake = FakeModel()
    external = [{"name": "jira__get", "description": "An issue", "parameters": {"type": "object", "properties": {}}}]
    body = {"question": "Do it", "environment": "Windows, PowerShell", "tools": ["read_file", "run_command"], "external": external}

    async def scenario(settings):
        await post(settings, "/v1/assist/ask/stream", body)
        _, first = await post(settings, AGENT, body)
        return first, await post(settings, AGENT, {**body, "steps": [answered(first[-1]["calls"])]})

    first, (status, final) = with_model(scenario, fake, tmp_path)
    names = [[tool["function"]["name"] for tool in request["tools"]] for request in fake.requests]
    assert names[0] == ["read_file"], "a question only looks"
    assert names[1] == ["read_file", "run_command", "jira__get"]
    assert first[-1]["calls"] and status == 200 and final[-1]["done"]
    system, task = fake.requests[1]["messages"][:2]
    assert system["content"].count("ask_developer") == 1 and "They only read" not in system["content"]
    assert "TASK:\nDo it" in task["content"] and "PowerShell" in task["content"]


@pytest.mark.parametrize("external", [
    {}, [3], [{"name": "a b", "parameters": {"type": "object"}}], [{"name": "read_file", "parameters": {"type": "object"}}],
    [{"name": "x"}], [{"name": "x", "parameters": {"type": "string"}}], [{"name": "x", "parameters": {"type": "object"}}] * 2,
    [{"name": "x", "description": "y" * 100_000, "parameters": {"type": "object"}}],
])
def test_bad_external_tools_are_rejected(tmp_path, external):
    body = {"question": "q", "tools": ["read_file"], "external": external}
    assert asyncio.run(post(Settings(data_dir=tmp_path), AGENT, body))[0] == 400


def test_the_agent_says_when_the_model_cannot_do_it(tmp_path):
    fake = FakeModel(takes_tools=False)

    async def scenario(settings):
        return [await post(settings, AGENT, {"question": "q", "tools": ["read_file"]}) for _ in range(2)]

    (_, streamed), (status, plain) = with_model(scenario, fake, tmp_path)
    assert streamed[-1]["status"] == 400 and "can use tools" in streamed[-1]["error"]
    assert status == 400 and "can use tools" in plain[0]["error"], "known from then on"


def test_the_agent_can_be_switched_off(tmp_path):
    async def info(settings):
        async with TestClient(TestServer(create_app(settings))) as client:
            return await (await client.get("/v1/info")).json()

    values = {"DEVFACTORY_DATA_DIR": str(tmp_path), "DEVFACTORY_MCP_ALLOWED": "npx -y a, https://mcp.example.com "}
    on = asyncio.run(info(Settings.from_env(values)))
    assert Settings.from_env({"DEVFACTORY_MCP_ALLOWED": ""}).mcp_allowed == ("*",)
    assert "agent" in on["features"] and on["mcp_allowed"] == ["npx -y a", "https://mcp.example.com"]
    off = Settings.from_env({**values, "DEVFACTORY_AGENT": "false"})
    assert "agent" not in asyncio.run(info(off))["features"]
    assert asyncio.run(post(off, AGENT, {"question": "q", "tools": ["read_file"]}))[0] == 403
    assert "agent" not in asyncio.run(info(Settings(data_dir=tmp_path, tools=False)))["features"]


def test_the_demo_agent_works_to_the_end(tmp_path):
    settings, steps, seen = Settings(data_dir=tmp_path), [], []
    while True:
        _, lines = asyncio.run(post(settings, AGENT, {"question": "x", "tools": ["write_file"], "steps": steps}))
        if "calls" not in lines[-1]:
            break
        seen += [call["name"] for call in lines[-1]["calls"]]
        steps.append(answered(lines[-1]["calls"]))
    assert seen == ["update_plan", "list_files", "write_file", "run_check", "update_plan"] and lines[-1]["done"]


def test_every_tool_is_only_declared_and_says_what_it_needs():
    for tool in (READING | ACTING).values():
        assert tool.declaration_only and tool.description
        schema = tool.parameters()
        assert set(schema["required"]) <= set(schema["properties"])


def test_the_first_steps_become_a_summary(tmp_path):
    fake = FakeModel()
    said = {**STEP, "calls": [{"id": "d", "name": "developer_says", "arguments": {}}], "results": [{"id": "d", "text": "Leave Calc.cs alone"}]}

    async def scenario(settings):
        body = {"question": "Fix it", "steps": [STEP, said]}
        return [await post(settings, "/v1/assist/agent/summary", b) for b in (body, {"question": "Fix it", "steps": []})]

    (status, answer), (empty, _) = with_model(scenario, fake, tmp_path)
    assert status == 200 and answer["text"] == "Done"
    assert empty == 400
    prompt = json.dumps(fake.requests[0]["messages"])
    assert "Leave Calc.cs alone" in prompt and "search_code" in prompt and not fake.requests[0].get("tools")
    off = Settings(data_dir=tmp_path, agent=False)
    assert asyncio.run(post(off, "/v1/assist/agent/summary", {"question": "x", "steps": [STEP]}))[0] == 403


def test_the_agent_knows_the_tools_it_is_told_about():
    text = load_instructions("assist_agent")
    for name in ("prove_fix", "start_app", "call_app", "app_output", "stop_app", "share_work"):
        assert name in ACTING and f"`{name}`" in text
    for name in ("developer_says", "summary_of_your_work"):  # the IDE writes them in the steps: they are not offered
        assert name not in ACTING and f"`{name}`" in text


# --- Screenshots
def with_images(*images) -> dict:
    steps = [{"text": "", "calls": [{**CALL, "id": f"c{i}"}], "results": [{"id": f"c{i}", "text": "a page", "image": image}]} for i, image in enumerate(images)]
    return {"question": "hi", "tools": ["search_code"], "steps": steps}


def jpeg(text: bytes) -> str:
    return base64.b64encode(b"\xff\xd8" + text).decode()


@pytest.mark.parametrize("vision", [True, False])
def test_the_model_sees_only_the_latest_screenshot_and_only_if_it_can(tmp_path, vision):
    fake = FakeModel()

    async def scenario(settings):
        settings = replace(settings, vision=vision)
        status, _ = await post(settings, "/v1/assist/ask/stream", with_images(jpeg(b"one"), jpeg(b"two")))
        assert status == 200
        async with TestClient(TestServer(create_app(settings))) as client:
            return (await (await client.get("/v1/info")).json())["features"]

    features = with_model(scenario, fake, tmp_path)
    sent = json.dumps(fake.requests[0]["messages"])
    assert jpeg(b"one") not in sent and (jpeg(b"two") in sent) == vision == ("screenshots" in features)


@pytest.mark.parametrize("image", ["%%%", 5, base64.b64encode(b"GIF89a").decode()])
def test_an_image_has_to_be_a_jpeg(tmp_path, image):
    async def scenario(settings):
        return (await post(replace(settings, vision=True), "/v1/assist/propose", {"instruction": "x", **with_images(image)}))[0]

    assert with_model(scenario, FakeModel(), tmp_path) == 400


def test_the_agent_is_told_about_its_tools():
    text = load_instructions("assist_agent") + load_instructions("assist_tools")
    assert all(name in text for name in ("look_at_page", "run_tests", "file_outline"))

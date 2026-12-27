"""The vLLM provider, against a stand-in that speaks vLLM's OpenAI-compatible API."""

import asyncio
import dataclasses
import json

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from devfactory.config import ConfigError, Settings
from devfactory.server import create_app

TOKEN = "s" * 32
MODEL = "coder"
FILE = {"path": "src/Calc.cs", "content": "class Calc {}\n"}
CHANGE = "SUMMARY:\nDone.\n\n=== FILE: src/Calc.cs ===\nclass Calc { }\n=== END FILE ===\n"


class FakeVllm:
    """vllm serve --api-key vllm-key --served-model-name coder --reasoning-parser qwen3 --max-model-len 1000"""

    def __init__(self) -> None:
        self.requests: list[dict] = []
        self.busy = False

    async def chat(self, request: web.Request) -> web.StreamResponse:
        body = await request.json()
        self.requests.append(body)

        def fail(status: int, message: str) -> web.Response:
            return web.json_response({"error": {"message": message, "type": "BadRequestError", "code": status}}, status=status)

        if request.headers.get("Authorization") != "Bearer vllm-key":
            return web.json_response({"error": "Unauthorized"}, status=401)
        if self.busy:
            return fail(429, "Too many requests")
        if body["model"] != MODEL:
            return fail(404, f"The model `{body['model']}` does not exist.")
        if len(json.dumps(body["messages"])) > 20_000:
            return fail(400, "This model's maximum context length is 1000 tokens. However, you requested 9000 tokens.")
        answer = CHANGE if "FILES YOU MAY CHANGE" in json.dumps(body["messages"]) else "It is a class."
        usage = {"prompt_tokens": 7, "completion_tokens": 5, "total_tokens": 12}
        base = {"id": "chatcmpl-1", "created": 1, "model": MODEL}
        if not body.get("stream"):
            message = {"role": "assistant", "reasoning": "SECRET THOUGHT", "content": answer}
            choice = {"index": 0, "message": message, "finish_reason": "stop"}
            return web.json_response({**base, "object": "chat.completion", "choices": [choice], "usage": usage})
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        deltas = [{"role": "assistant", "content": ""}, {"reasoning": "SECRET THOUGHT"}]
        deltas += [{"content": word + " "} for word in answer.split()]
        chunks = [{"choices": [{"index": 0, "delta": d, "finish_reason": None}]} for d in deltas]
        chunks.append({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
        chunks.append({"choices": [], "usage": usage})
        for chunk in chunks:
            await response.write(f"data: {json.dumps({**base, 'object': 'chat.completion.chunk', **chunk})}\n\n".encode())
        await response.write(b"data: [DONE]\n\n")
        return response


def with_vllm(tmp_path, scenario, **changes):
    async def go():
        fake = FakeVllm()
        app = web.Application()
        app.router.add_post("/v1/chat/completions", fake.chat)
        async with TestServer(app) as vllm:
            settings = Settings(
                provider="vllm", vllm_url=str(vllm.make_url("/v1")), model_strong=MODEL, api_token=TOKEN, data_dir=tmp_path
            )
            server = TestServer(create_app(dataclasses.replace(settings, **changes)))
            async with TestClient(server, headers={"Authorization": f"Bearer {TOKEN}"}) as client:
                return await scenario(client, fake)

    return asyncio.run(go())


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setenv("VLLM_API_KEY", "vllm-key")


async def ask(client, question="What is it?", files=(FILE,)):
    response = await client.post("/v1/assist/ask", json={"question": question, "files": list(files)})
    return response.status, await response.json()


def test_ask_stream_and_propose_never_show_the_reasoning(tmp_path):
    async def scenario(client, fake):
        answer = await ask(client)
        stream = await client.post("/v1/assist/ask/stream", json={"question": "What is it?", "files": [FILE]})
        lines = [json.loads(line) for line in (await stream.text()).splitlines()]
        proposal = await client.post("/v1/assist/propose", json={"instruction": "Add a space", "files": [FILE]})
        return answer, lines, await proposal.json(), fake.requests

    (status, answer), lines, proposal, requests = with_vllm(tmp_path, scenario)

    assert (status, answer["answer"], answer["tokens"]) == (200, "It is a class.", 12)
    assert "".join(line.get("delta", "") for line in lines).strip() == "It is a class."
    assert lines[-1] == {"done": True, "tokens": 12}
    assert proposal["changes"][0]["path"] == "src/Calc.cs"
    assert "SECRET" not in json.dumps([answer, lines, proposal])
    assert [r["model"] for r in requests] == [MODEL] * 3
    assert requests[0]["messages"][0]["role"] == "system"


def test_info_offers_no_foundry_sign_in(tmp_path):
    async def scenario(client, fake):
        return await (await client.get("/v1/info")).json(), await (await client.get("/v1/whoami")).json()

    info, who = with_vllm(tmp_path, scenario)
    assert info["auth"] == "service" and "foundry" not in info
    assert (who["provider"], who["models"]["strong"]) == ("vllm", MODEL)


def test_the_answer_limit_can_be_left_to_vllm(tmp_path):
    async def scenario(client, fake):
        await ask(client)
        return fake.requests[0]

    limited = with_vllm(tmp_path / "a", scenario, max_output_tokens=500)
    free = with_vllm(tmp_path / "b", scenario, max_output_tokens=0)
    limits = ("max_tokens", "max_completion_tokens")
    assert [limited[k] for k in limits if k in limited] == [500]
    assert not any(k in free for k in limits)


def test_failures_say_what_to_check_and_never_blame_the_developers_sign_in(tmp_path, monkeypatch):
    async def too_long(client, fake):
        return await ask(client, files=[{"path": "a.cs", "content": "x" * 30_000}])

    async def busy(client, fake):
        fake.busy = True
        return await ask(client)

    async def plain(client, fake):
        return await ask(client)

    status, body = with_vllm(tmp_path, too_long)
    assert status == 413 and "context" in body["error"]
    status, body = with_vllm(tmp_path, plain, model_strong="other")
    assert status == 502 and "DEVFACTORY_MODEL_STRONG" in body["error"]
    assert with_vllm(tmp_path, busy)[0] == 429
    status, body = with_vllm(tmp_path, plain, vllm_url="http://127.0.0.1:9/v1")
    assert status == 502 and "could not be reached" in body["error"]
    monkeypatch.setenv("VLLM_API_KEY", "wrong")
    status, body = with_vllm(tmp_path, plain)
    assert status == 502 and "VLLM_API_KEY" in body["error"] and "auth" not in body


def test_settings():
    def url(value):
        return Settings.from_env({"DEVFACTORY_PROVIDER": "vllm", "DEVFACTORY_VLLM_URL": value}).vllm_url

    assert url("") == "http://127.0.0.1:8000/v1"
    assert url("http://gpu:8000/") == url("http://gpu:8000/v1/") == "http://gpu:8000/v1"
    for wrong in ("gpu:8000", "ftp://gpu", "http://"):
        with pytest.raises(ConfigError, match="DEVFACTORY_VLLM_URL"):
            url(wrong)

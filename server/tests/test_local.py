"""The local mode against a stand-in for a model server with the OpenAI API, and `devfactory check`."""

import asyncio
import dataclasses
import json

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from devfactory.check import check
from devfactory.config import ConfigError, LocalSettings, ModelNames, Settings
from devfactory.server import create_app


class FakeModelServer:
    """Knows one model, "qwen", and answers in one piece or streamed."""

    def __init__(self) -> None:
        self.authorizations: list[str] = []

    async def chat(self, request: web.Request) -> web.StreamResponse:
        body = await request.json()
        self.authorizations.append(request.headers.get("Authorization", ""))
        if body["model"] != "qwen":
            return web.json_response({"error": {"message": "model not found"}}, status=404)
        if len(json.dumps(body["messages"])) > 20_000:
            message = "This model's maximum context length is 4096 tokens. However, you requested 9000 tokens."
            return web.json_response({"error": {"message": message, "code": 400}}, status=400)
        common = {"id": "1", "created": 0, "model": "qwen"}
        if not body.get("stream"):
            return web.json_response({
                **common, "object": "chat.completion",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": "Hello there"}, "finish_reason": "stop"}],
            })
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        for text in ("Hello ", "there"):
            chunk = {**common, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"content": text}}]}
            await response.write(f"data: {json.dumps(chunk)}\n\n".encode())
        await response.write(b"data: [DONE]\n\n")
        return response

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.post("/v1/chat/completions", self.chat)])
        return app


def local_settings(tmp_path, url: str, model: str = "qwen", **changes) -> Settings:
    local = LocalSettings(url=f"{url}/v1", models=ModelNames(model), **changes)
    return Settings(mode="local", local=local, data_dir=tmp_path)


def run(scenario):
    """Runs scenario(address, fake) with the stand-in listening."""

    async def main():
        fake = FakeModelServer()
        async with TestServer(fake.app()) as server:
            return await scenario(str(server.make_url("")).rstrip("/"), fake)

    return asyncio.run(main())


async def ask(settings: Settings, path: str = "/v1/assist/ask", question: str = "hi") -> tuple[int, str]:
    async with TestClient(TestServer(create_app(settings))) as client:
        response = await client.post(path, json={"question": question})
        return response.status, await response.text()


def test_the_local_model_answers_whole_and_streamed(tmp_path):
    async def scenario(url, fake):
        settings = local_settings(tmp_path, url, api_key="key")
        return await ask(settings), await ask(settings, "/v1/assist/ask/stream"), fake.authorizations

    (status, whole), (_, streamed), authorizations = run(scenario)
    assert status == 200 and json.loads(whole)["answer"] == "Hello there"
    assert json.loads(whole)["tokens"] > 0, "estimated when the model server does not report them"
    assert [json.loads(line).get("delta") for line in streamed.splitlines()] == ["Hello ", "there", None]
    assert set(authorizations) == {"Bearer key"}


def test_failures_say_what_to_look_at(tmp_path):
    async def scenario(url, fake):
        return await ask(local_settings(tmp_path, url, model="missing"))

    status, body = run(scenario)
    assert status == 502 and "does not have the configured model" in body
    status, body = asyncio.run(ask(local_settings(tmp_path, "http://127.0.0.1:9")))
    assert status == 502 and "cannot be reached" in body


def test_what_does_not_fit_in_the_context_is_not_a_broken_server(tmp_path):
    async def scenario(url, fake):
        return await ask(local_settings(tmp_path, url), question="x" * 19_990)

    status, body = run(scenario)
    assert status == 413 and "context" in body


def test_the_address_of_vllm_may_leave_out_its_path():
    def url(value):
        return Settings.from_env({"DEVFACTORY_LOCAL_URL": value}).local.url

    assert url("") == "http://127.0.0.1:8000/v1"
    assert url("http://gpu:8000/") == url("http://gpu:8000/v1/") == "http://gpu:8000/v1"


@pytest.mark.parametrize("local, name", [
    (LocalSettings(), "DEVFACTORY_LOCAL_MODEL_STRONG"),
    (LocalSettings(url="localhost:11434", models=ModelNames("qwen")), "DEVFACTORY_LOCAL_URL"),
])
def test_missing_settings_are_named(tmp_path, local, name):
    with pytest.raises(ConfigError, match=name):
        create_app(Settings(mode="local", local=local, data_dir=tmp_path))


def test_check_tries_both_models(tmp_path):
    async def scenario(url, fake):
        good, bad = [], []
        settings = local_settings(tmp_path, url)
        broken = dataclasses.replace(settings, local=dataclasses.replace(settings.local, models=ModelNames("qwen", "typo")))
        return await check(settings, good.append), good, await check(broken, bad.append), bad

    passed, good, failed, bad = run(scenario)
    assert passed and [line[:5].strip() for line in good] == ["ok", "--", "--", "--", "ok", "WARN"]
    assert not failed and bad[-1].startswith("FAIL  fast model typo") and "does not have" in bad[-1]

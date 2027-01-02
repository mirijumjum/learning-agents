"""Seeing and changing the local model from the IDE, and the limits that come from its context."""

import asyncio
import dataclasses
import json

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from patolink import model_link
from patolink.config import LocalSettings, ModelNames, Settings
from patolink.model_link import can_change, with_saved_model
from patolink.server import create_app


class Models:
    """A model server that has "small" and "big:latest"."""

    def __init__(self, context: int = 0, ollama: int = 0) -> None:
        self.context, self.ollama = context, ollama
        self.keys: list[str] = []

    async def models(self, request: web.Request) -> web.Response:
        self.keys.append(request.headers.get("Authorization", ""))
        extra = {"max_model_len": self.context} if self.context else {}
        return web.json_response({"data": [{"id": name, **extra} for name in ("small", "big:latest")]})

    async def running(self, request: web.Request) -> web.Response:
        return web.json_response({"models": [{"name": "small", "context_length": self.ollama}] if self.ollama else []})

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/v1/models", self.models), web.get("/api/ps", self.running)])
        return app


def run(settings: Settings, scenario, models: Models | None = None):
    async def main():
        async with TestServer((models or Models()).app()) as server:
            url = str(server.make_url("/v1"))
            mine = dataclasses.replace(settings, local=dataclasses.replace(settings.local, url=settings.local.url or url))
            async with TestClient(TestServer(create_app(mine))) as client:
                return await scenario(client, url)

    return asyncio.run(main())


def local(tmp_path, model: str = "small", url: str = "", **changes) -> Settings:
    return Settings(mode="local", local=LocalSettings(url=url, models=ModelNames(model)), data_dir=tmp_path, **changes)


async def state(client) -> str:
    return (await (await client.get("/v1/info")).json())["model_state"]


def test_says_whether_the_model_is_there(tmp_path):
    async def scenario(client, url):
        return await state(client)

    assert run(local(tmp_path), scenario) == "ok"
    assert run(local(tmp_path, "big"), scenario) == "ok", "Ollama adds :latest"
    assert run(local(tmp_path, "other"), scenario) == "missing"
    assert run(local(tmp_path, url="http://127.0.0.1:9/v1"), scenario) == "down"
    assert run(Settings(data_dir=tmp_path), scenario) == "", "the demo has none"


def test_another_model_is_chosen_from_the_ide_and_lasts(tmp_path):
    demo = Settings(data_dir=tmp_path)

    async def scenario(client, url):
        found = await client.post("/v1/model/find", json={"url": url.removesuffix("/v1")})
        assert await found.json() == {"url": url, "models": ["big:latest", "small"]}
        wrong = await client.put("/v1/model", json={"url": url, "strong": "other"})
        assert wrong.status == 400 and "does not have" in (await wrong.json())["error"]
        assert (await client.put("/v1/model", json={"url": "http://127.0.0.1:9", "strong": "small"})).status == 502
        assert (await (await client.get("/v1/info")).json())["mode"] == "demo", "nothing has changed"
        saved = await (await client.put("/v1/model", json={"url": url, "strong": "small", "fast": "big:latest"})).json()
        assert (saved["strong"], saved["fast"], saved["state"]) == ("small", "big:latest", "ok")
        info = await (await client.get("/v1/info")).json()
        assert info["mode"] == "local" and "model_choice" in info["features"]
        assert (await (await client.get("/v1/whoami")).json())["models"] == {"strong": "small", "fast": "big:latest"}

    run(demo, scenario)
    again = with_saved_model(dataclasses.replace(demo, local=dataclasses.replace(demo.local, url=json.loads((tmp_path / "model.json").read_text())["instead_of"]["url"])))
    assert (again.mode, again.models.strong) == ("local", "small")
    assert with_saved_model(local(tmp_path, "other", "http://127.0.0.1:1/v1")).models.strong == "other", "the environment has changed"


def test_only_on_a_server_of_this_computer(tmp_path):
    settings = local(tmp_path)
    assert can_change(settings) and can_change(Settings())
    for shared in ({"api_token": "x" * 30}, {"host": "0.0.0.0"}, {"behind_proxy": True}, {"mode": "palantir"}):
        assert not can_change(dataclasses.replace(settings, **shared))

    async def refused(client, url):
        headers = {"Authorization": f"Bearer {'x' * 30}"}
        assert "model_settings" not in (await (await client.get("/v1/info")).json())["features"]
        return [(await client.get("/v1/model", headers=headers)).status, (await client.put("/v1/model", json={}, headers=headers)).status]

    assert run(dataclasses.replace(settings, api_token="x" * 30), refused) == [403, 403]

    async def from_a_web_page(client, url):
        plain = await client.put("/v1/model", data=json.dumps({"url": url, "strong": "small"}), headers={"Content-Type": "text/plain"})
        renamed = await client.get("/v1/model", headers={"Host": "evil.example"})
        return plain.status, renamed.status

    assert run(settings, from_a_web_page) == (415, 403)


def test_a_key_never_goes_to_another_server(tmp_path):
    settings = local(tmp_path, url="http://127.0.0.1:9/v1")
    settings = dataclasses.replace(settings, local=dataclasses.replace(settings.local, api_key="secret"))
    models = Models()

    async def scenario(client, url):
        assert (await client.put("/v1/model", json={"url": url, "strong": "small"})).status == 200

    run(settings, scenario, models)
    assert set(models.keys) == {""}


@pytest.mark.parametrize("models", [Models(context=16384), Models(ollama=16384)])
def test_the_limits_come_from_the_context(tmp_path, models):
    async def scenario(client, url):
        info = await (await client.get("/v1/info")).json()
        shown = await (await client.get("/v1/model")).json()
        return info["guide_chars"], shown["max_output_tokens"], shown["context"]

    assert run(local(tmp_path, fits_guide=True, fits_output=True), scenario, models) == (24576, 4096, 16384)
    assert run(local(tmp_path), scenario, models) == (60000, 16000, 16384), "set by hand"


def test_limits_of_any_context():
    settings = Settings.from_env({})
    assert settings.fitted(0) is settings
    assert (settings.fitted(200_000).max_output_tokens, settings.fitted(200_000).guide_chars) == (16000, 60000)
    assert (settings.fitted(2048).max_output_tokens, settings.fitted(2048).guide_chars) == (512, 4000)
    by_hand = Settings.from_env({"PATOLINK_GUIDE_CHARS": "30000"}).fitted(8192)
    assert (by_hand.guide_chars, by_hand.max_output_tokens) == (30000, 2048)


def test_many_ides_are_one_look(tmp_path, monkeypatch):
    seen = []

    async def look(*args):
        seen.append(args)
        return model_link.Look("ok")

    monkeypatch.setattr(model_link, "look", look)

    async def scenario(client, url):
        await asyncio.gather(*(client.get("/v1/info") for _ in range(5)))

    run(local(tmp_path), scenario)
    assert len(seen) == 1


def test_the_context_is_remembered_when_ollama_unloads_the_model(tmp_path, monkeypatch):
    models = Models(ollama=16384)
    monkeypatch.setattr(model_link, "FRESH_SECONDS", 0)

    async def scenario(client, url):
        before = await (await client.get("/v1/info")).json()
        models.ollama = 0
        return before["guide_chars"], (await (await client.get("/v1/info")).json())["guide_chars"]

    assert run(local(tmp_path, fits_guide=True, fits_output=True), scenario, models) == (24576, 24576)


def test_before_loading_the_context_is_what_ollama_was_told(monkeypatch):
    monkeypatch.setenv("OLLAMA_CONTEXT_LENGTH", "16384")
    assert model_link._expected_context("http://127.0.0.1:11434/v1") == 16384
    assert model_link._expected_context("http://127.0.0.1:8000/v1") == 0, "vLLM says it by itself"
    monkeypatch.setenv("OLLAMA_CONTEXT_LENGTH", "")
    assert model_link._expected_context("http://127.0.0.1:11434/v1") == 0

"""The foundry provider against a stand-in for Foundry's token endpoint and LLM proxy."""

import asyncio
import dataclasses

import pytest
from agent_framework import Agent
from aiohttp import web
from aiohttp.test_utils import TestServer

from devfactory import foundry
from devfactory.config import ConfigError, Settings
from devfactory.llm import make_client_factory


class FakeFoundry:
    def __init__(self, expires_in: int = 3600) -> None:
        self.expires_in = expires_in
        self.issued = 0
        self.seen: list[tuple[str, str]] = []  # (path, Authorization)

    async def token(self, request: web.Request) -> web.Response:
        form = await request.post()
        if (form.get("grant_type"), form.get("client_id"), form.get("client_secret"), form.get("scope")) != (
            "client_credentials",
            "app-id",
            "app-secret",
            foundry.SCOPE,
        ):
            return web.json_response({"error": "invalid_client"}, status=401)
        self.issued += 1
        return web.json_response({"access_token": f"token-{self.issued}", "expires_in": self.expires_in})

    async def openai(self, request: web.Request) -> web.Response:
        body = await request.json()
        self.seen.append((request.path, request.headers.get("Authorization", "")))
        return web.json_response(
            {
                "id": "chatcmpl-1",
                "object": "chat.completion",
                "created": 0,
                "model": body["model"],
                "choices": [
                    {"index": 0, "message": {"role": "assistant", "content": "hola"}, "finish_reason": "stop"}
                ],
                "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4},
            }
        )

    async def anthropic(self, request: web.Request) -> web.Response:
        body = await request.json()
        self.seen.append((request.path, request.headers.get("Authorization", "")))
        return web.json_response(
            {
                "id": "msg_1",
                "type": "message",
                "role": "assistant",
                "model": body["model"],
                "content": [{"type": "text", "text": "hola"}],
                "stop_reason": "end_turn",
                "stop_sequence": None,
                "usage": {"input_tokens": 3, "output_tokens": 1},
            }
        )

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes(
            [
                web.post(foundry.TOKEN_PATH, self.token),
                web.post("/api/v2/llm/proxy/openai/v1/chat/completions", self.openai),
                web.post("/api/v2/llm/proxy/anthropic/v1/messages", self.anthropic),
            ]
        )
        return app


async def ask_twice(fake: FakeFoundry, api: str, **credentials) -> None:
    async with TestServer(fake.app()) as server:
        url = str(server.make_url("/"))
        token = foundry.FoundryToken(url, **credentials)
        client = foundry.make_client("ri.language-model-service..language-model.x", url, api, token, 30)
        agent = Agent(client, "Be brief.", name="t")
        for _ in range(2):
            assert (await agent.run("hi")).text == "hola"


@pytest.mark.parametrize(
    ("api", "path"),
    [
        ("openai", "/api/v2/llm/proxy/openai/v1/chat/completions"),
        ("anthropic", "/api/v2/llm/proxy/anthropic/v1/messages"),
    ],
)
def test_client_credentials_reach_the_proxy_as_a_bearer_token(api, path):
    if api == "anthropic":
        pytest.importorskip("agent_framework.anthropic")
    fake = FakeFoundry()
    asyncio.run(ask_twice(fake, api, client_id="app-id", client_secret="app-secret"))

    assert fake.seen == [(path, "Bearer token-1")] * 2
    assert fake.issued == 1  # cached between requests


def test_short_lived_tokens_are_renewed():
    fake = FakeFoundry(expires_in=1)  # already inside the renewal margin
    asyncio.run(ask_twice(fake, "openai", client_id="app-id", client_secret="app-secret"))

    assert [auth for _, auth in fake.seen] == ["Bearer token-1", "Bearer token-2"]


def test_fixed_token_skips_the_token_endpoint():
    fake = FakeFoundry()
    asyncio.run(ask_twice(fake, "openai", token="personal-token"))

    assert fake.issued == 0
    assert {auth for _, auth in fake.seen} == {"Bearer personal-token"}


def test_wrong_credentials_fail_without_leaking_them():
    fake = FakeFoundry()
    # Agent Framework wraps the error, but keeps its text.
    with pytest.raises(Exception, match="refused the client credentials") as error:
        asyncio.run(ask_twice(fake, "openai", client_id="app-id", client_secret="wrong"))
    assert "401" in str(error.value) and "wrong" not in str(error.value)
    assert fake.seen == []


def test_settings_and_factory_validation(monkeypatch):
    for name in ("FOUNDRY_TOKEN", "FOUNDRY_CLIENT_ID", "FOUNDRY_CLIENT_SECRET"):
        monkeypatch.delenv(name, raising=False)
    env = {"DEVFACTORY_PROVIDER": "foundry", "DEVFACTORY_FOUNDRY_API": "anthropic"}
    settings = Settings.from_env(env)
    assert (settings.provider, settings.foundry_api) == ("foundry", "anthropic")
    with pytest.raises(ConfigError, match="DEVFACTORY_FOUNDRY_API"):
        Settings.from_env({**env, "DEVFACTORY_FOUNDRY_API": "gemini"})

    settings = dataclasses.replace(settings, model_strong="ri.x", foundry_api="openai")
    with pytest.raises(ConfigError, match="DEVFACTORY_FOUNDRY_URL"):
        make_client_factory(settings)
    with pytest.raises(ConfigError, match="FOUNDRY_TOKEN"):
        make_client_factory(dataclasses.replace(settings, foundry_url="https://example.palantirfoundry.com"))

    monkeypatch.setenv("FOUNDRY_TOKEN", "t")
    factory = make_client_factory(dataclasses.replace(settings, foundry_url="https://example.palantirfoundry.com"))
    assert factory("coder") is factory("translator")  # one model -> one shared client


def test_proxy_urls():
    assert foundry.proxy_base_url("https://x.palantirfoundry.com/", "openai") == (
        "https://x.palantirfoundry.com/api/v2/llm/proxy/openai/v1"
    )
    assert foundry.proxy_base_url("https://x.palantirfoundry.com", "anthropic") == (
        "https://x.palantirfoundry.com/api/v2/llm/proxy/anthropic"
    )

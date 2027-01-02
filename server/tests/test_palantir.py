"""The palantir mode against a stand-in for Foundry's token endpoint and LLM proxy."""

import asyncio
import dataclasses

import pytest
from agent_framework import Agent
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from patolink.backends import create_client_factory, palantir
from patolink.config import ConfigError, ModelNames, PalantirSettings, Settings
from patolink.server import create_app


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
            palantir.SCOPE,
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
                web.post(palantir.TOKEN_PATH, self.token),
                web.post("/api/v2/llm/proxy/openai/v1/chat/completions", self.openai),
                web.post("/api/v2/llm/proxy/anthropic/v1/messages", self.anthropic),
            ]
        )
        return app


MODEL = "ri.language-model-service..language-model.x"


def settings_for(url: str, api: str = "openai", **credentials) -> Settings:
    return Settings(mode="palantir", palantir=PalantirSettings(url=url, api=api, models=ModelNames(MODEL), **credentials))


async def ask_twice(fake: FakeFoundry, api: str, **credentials) -> None:
    async with TestServer(fake.app()) as server:
        factory = create_client_factory(settings_for(str(server.make_url("")).rstrip("/"), api, **credentials))
        agent = Agent(factory("assist_propose"), "Be brief.", name="t")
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
    with pytest.raises(Exception, match="refused the server's client credentials") as error:
        asyncio.run(ask_twice(fake, "openai", client_id="app-id", client_secret="wrong"))
    assert "401" in str(error.value) and "wrong" not in str(error.value)
    assert fake.seen == []


def test_missing_settings_are_named():
    url, models = "https://example.palantirfoundry.com", ModelNames("ri.x")
    for incomplete, name in (
        (PalantirSettings(models=models, token="t"), "PATOLINK_PALANTIR_URL"),
        (PalantirSettings(url="http://example.palantirfoundry.com", models=models, token="t"), "PATOLINK_PALANTIR_URL"),
        (PalantirSettings(url=url, token="t"), "PATOLINK_PALANTIR_MODEL_STRONG"),
        (PalantirSettings(url=url, models=models, client_id="only-the-id"), "PATOLINK_PALANTIR_CLIENT_SECRET"),
    ):
        with pytest.raises(ConfigError, match=name):
            create_client_factory(Settings(mode="palantir", palantir=incomplete))


def test_one_model_shares_one_client():
    factory = create_client_factory(settings_for("https://example.palantirfoundry.com", token="t"))
    assert factory("assist_propose") is factory("assist_guide_area")


@pytest.mark.parametrize("credentials, status, message", [
    ({"client_id": "app-id", "client_secret": "app-secret"}, 200, None),
    ({"client_id": "app-id", "client_secret": "wrong"}, 503, "refused the server's client credentials"),
])
def test_requests_use_the_servers_credentials(tmp_path, credentials, status, message):
    fake = FakeFoundry()

    async def scenario():
        async with TestServer(fake.app()) as server:
            settings = dataclasses.replace(settings_for(str(server.make_url("")).rstrip("/"), **credentials), data_dir=tmp_path)
            async with TestClient(TestServer(create_app(settings))) as client:
                response = await client.post("/v1/assist/ask", json={"question": "hi"})
                return response.status, await response.json()

    got, body = asyncio.run(scenario())
    assert got == status
    if message:
        assert message in body["error"] and "auth" not in body, "signing in again would not help the developer"
    else:
        assert body["answer"] == "hola" and fake.seen[0][1] == "Bearer token-1"

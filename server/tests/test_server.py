import asyncio

import pytest
from aiohttp.test_utils import TestClient, TestServer

from patolink.config import ConfigError, Settings
from patolink.server import create_app

TOKEN = "t" * 32
ASK = {"question": "hi"}


def ask(tmp_path, headers=None, **changes) -> tuple[int, str]:
    async def scenario():
        async with TestClient(TestServer(create_app(Settings(data_dir=tmp_path, **changes)))) as client:
            assert (await client.get("/healthz")).status == 200
            response = await client.post("/v1/assist/ask", json=ASK, headers=headers)
            return response.status, await response.text()

    return asyncio.run(scenario())


def test_nobody_comes_in_without_the_token(tmp_path):
    assert ask(tmp_path, api_token=TOKEN)[0] == 401
    assert ask(tmp_path, {"Authorization": f"Bearer {TOKEN}"}, api_token=TOKEN)[0] == 200


def test_kill_switch(tmp_path):
    assert ask(tmp_path, enabled=False)[0] == 503


def test_token_ceiling_stops_the_request(tmp_path):
    status, text = ask(tmp_path, max_tokens_per_job=0)
    assert status == 413 and "budget" in text


def test_unsafe_network_server_does_not_start(tmp_path):
    with pytest.raises(ConfigError):
        create_app(Settings(data_dir=tmp_path, host="0.0.0.0"))

"""The project guide: notes about each area of a repository, and their use in later requests."""

import asyncio

import pytest
from aiohttp.test_utils import TestClient, TestServer

from devfactory import assist, project_guide
from devfactory.assist import SourceFile
from devfactory.assist.prompts import propose_prompt
from devfactory.config import ConfigError, Settings
from devfactory.server import create_app

FILES = [{"path": "src/Calc.cs", "content": "class Calc {}\n"}]


def call(settings, method, path, body=None):
    async def run():
        async with TestClient(TestServer(create_app(settings))) as client:
            response = await client.request(method, path, json=body)
            return response.status, await response.json()

    return asyncio.run(run())


def test_the_server_says_how_much_it_reads_at_a_time(tmp_path):
    _, info = call(Settings(data_dir=tmp_path, guide_chars=20_000), "GET", "/v1/info")
    assert "project_guide" in info["features"]
    assert info["guide_chars"] == 20_000
    _, info = call(Settings(data_dir=tmp_path, max_context_chars=30_000), "GET", "/v1/info")
    assert info["guide_chars"] == 30_000, "never more than a request takes"


@pytest.mark.parametrize("part", ["area", "overview"])
def test_it_writes_each_part(tmp_path, part):
    status, body = call(Settings(data_dir=tmp_path), "POST", "/v1/assist/guide", {"part": part, "name": "src", "files": FILES})
    assert status == 200
    assert "`src/Calc.cs`" in body["text"]
    assert body["tokens"] > 0


@pytest.mark.parametrize(
    "body",
    [
        {"part": "other", "name": "src", "files": FILES},
        {"part": ["area"], "name": "src", "files": FILES},
        {"part": "area", "files": FILES},
        {"part": "area", "name": "src", "files": []},
        {"part": "area", "name": "src", "files": [{"path": "../x", "content": ""}]},
    ],
)
def test_it_rejects_bad_requests(tmp_path, body):
    assert call(Settings(data_dir=tmp_path), "POST", "/v1/assist/guide", body)[0] == 400


def test_an_empty_answer_is_an_error(tmp_path, monkeypatch):
    async def thinks_only(*args):
        return "<think>nothing to say</think>"

    monkeypatch.setattr(project_guide, "ask_agent", thinks_only)
    status, body = call(Settings(data_dir=tmp_path), "POST", "/v1/assist/guide", {"part": "area", "name": "src", "files": FILES})
    assert status == 502 and "empty" in body["error"]


def test_questions_and_changes_carry_the_guide():
    files = [SourceFile("a.cs", "x\n")]
    asked = assist.ask_prompt("Why?", files, None, "It sells ducks.")
    changed = propose_prompt("Do it", "edit", files, None, [], "It sells ducks.")
    for prompt in (asked, changed):
        assert prompt.index("=== FILE: a.cs") < prompt.index("PROJECT GUIDE") < prompt.index("It sells ducks.")
    assert "PROJECT GUIDE" not in assist.ask_prompt("Why?", files, None)


def test_the_guide_is_checked_like_any_text(tmp_path):
    settings = Settings(data_dir=tmp_path)
    assert call(settings, "POST", "/v1/assist/ask", {"question": "q", "guide": "notes"})[0] == 200
    assert call(settings, "POST", "/v1/assist/ask", {"question": "q", "guide": 3})[0] == 400
    assert call(settings, "POST", "/v1/assist/ask", {"question": "q", "guide": "x" * 60_001})[0] == 400


def test_the_reading_size_comes_from_the_environment():
    assert Settings.from_env({"DEVFACTORY_GUIDE_CHARS": "20000"}).guide_chars == 20_000
    with pytest.raises(ConfigError, match="GUIDE_CHARS"):
        Settings.from_env({"DEVFACTORY_GUIDE_CHARS": "10"}).check_server()

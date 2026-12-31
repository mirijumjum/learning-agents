"""The model a developer chooses, the pages the agent reads, the ratings and the notice of a new version."""

import json
import re
from datetime import date, timedelta
from pathlib import Path

import pytest
from test_signin import run
from test_usage_and_team import AGENT, ASK, people

from devfactory.agents import client_per_model
from devfactory.config import ConfigError, LocalSettings, ModelNames, Settings
from devfactory.files import AssistError
from devfactory.api.general import features, latest_extensions
from devfactory.usage import UsageLog, parse_rating

EXTENSIONS = Path(__file__).resolve().parents[2] / "extensions"
PAGE = "https://docs.example.com/guide"


# --- The model ----------------------------------------------------------------
def test_each_request_chooses_its_model(tmp_path):
    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        return [await ana.call("POST", "/v1/assist/ask", {**ASK, **more}) for more in ({}, {"model": "strong"}, {"model": "fast"}, {"model": "huge"})]

    default, strong, fast, wrong = run(tmp_path, scenario)
    assert default[1]["answer"] == strong[1]["answer"] and "fast model" not in strong[1]["answer"]
    assert "fast model" in fast[1]["answer"]
    assert wrong[0] == 400 and "'model'" in wrong[1]["error"]


def test_the_chosen_tier_wins_over_that_of_the_role():
    factory = client_per_model(ModelNames("big", "small"), lambda model: model)
    assert [factory("assist_ask"), factory("assist_ask", "fast"), factory("assist_complete"), factory("assist_complete", "strong")] == ["big", "small", "small", "big"]


@pytest.mark.parametrize("models, offered", [(ModelNames("big", "small"), True), (ModelNames("big"), False), (ModelNames("big", "big"), False)])
def test_the_choice_is_only_offered_with_two_models(models, offered):
    assert ("model_choice" in features(Settings(mode="local", local=LocalSettings(models=models)))) is offered


# --- Web pages ----------------------------------------------------------------
@pytest.mark.parametrize("allowed", [True, False])
def test_the_agent_asks_for_the_page_the_task_links_to(tmp_path, allowed):
    body = {"question": f"Follow {PAGE}.", "tools": ["list_files", "read_page"], "steps": [
        {"calls": [{"id": str(i), "name": "list_files", "arguments": {}}], "results": [{"id": str(i), "text": "a"}]} for i in range(2)]}

    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        return (await ana.call("POST", "/v1/assist/agent/stream", body))[1]

    text = run(tmp_path, scenario, web_pages=allowed)
    call = json.loads(text.strip().splitlines()[-1])["calls"][0]
    assert (call["name"] == "read_page") is allowed
    assert not allowed or call["arguments"]["url"] == PAGE


# --- Ratings ------------------------------------------------------------------
def test_ratings_reach_the_manager_without_names(tmp_path):
    async def scenario(client, identity):
        ana, boss = people(client, identity, "ana", "boss")
        for kind, good, before in (("ask", True, None), ("fix", False, None), ("fix", False, None), ("fix", True, False)):
            assert (await ana.call("POST", "/v1/feedback", {"kind": kind, "good": good, "before": before}))[0] == 200
        wrong = await ana.call("POST", "/v1/feedback", {"kind": "secret code", "good": True})
        return wrong[0], (await ana.call("GET", "/v1/usage"))[1], (await boss.call("GET", "/v1/usage/team"))[1]

    wrong, mine, team = run(tmp_path, scenario, managers=("boss@company.com",))
    assert wrong == 400 and "ratings" not in mine
    assert team["ratings"] == [{"kind": "fix", "good": 1, "bad": 1}, {"kind": "ask", "good": 1, "bad": 0}]
    assert "ana" not in json.dumps(team["ratings"])


def test_a_rating_can_be_taken_back(tmp_path):
    log, today = UsageLog(tmp_path), date.today()
    log.rate("ask", True)
    log.rate("ask", None, True)
    log.rate("agent", None, True)  # said on another day
    assert log.ratings(today, today) == []
    assert log.ratings(today - timedelta(days=9), today - timedelta(days=1)) == []
    log.close()


@pytest.mark.parametrize("body", [{}, {"kind": "guide", "good": True}, {"kind": "ask", "good": 1}, {"kind": "ask", "good": "yes"}, {"kind": ["ask"], "good": True}])
def test_bad_ratings_are_rejected(body):
    with pytest.raises(AssistError):
        parse_rating(body)


# --- New versions -------------------------------------------------------------
def test_the_ide_learns_which_is_the_latest_version(tmp_path):
    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        return (await ana.call("GET", "/v1/whoami"))[1]["extensions"]

    told = run(tmp_path, scenario, extensions_url="https://intranet.example.com/patogramer")
    assert told["url"] == "https://intranet.example.com/patogramer"
    for ide in ("vscode", "visual_studio"):
        notes = told[ide]["notes"]
        assert re.fullmatch(r"\d+\.\d+\.\d+", told[ide]["version"]) and len(notes["en"]) == len(notes["es"]) > 0


@pytest.mark.skipif(not EXTENSIONS.is_dir(), reason="the server alone, without the extensions")
def test_the_versions_told_are_those_of_the_repository():
    told = latest_extensions(Settings())
    vscode = json.loads((EXTENSIONS / "vscode" / "package.json").read_text(encoding="utf-8"))["version"]
    manifest = (EXTENSIONS / "visual-studio" / "src" / "DevFactory.VisualStudio" / "source.extension.vsixmanifest").read_text(encoding="utf-8")
    assert told["vscode"]["version"] == vscode
    assert told["visual_studio"]["version"] == re.search(r'<Identity[^>]*\sVersion="([^"]+)"', manifest).group(1)


def test_the_download_address_must_be_safe():
    with pytest.raises(ConfigError, match="DEVFACTORY_EXTENSIONS_URL"):
        Settings(extensions_url="http://intranet.example.com").check_server()


def test_the_agent_request_of_older_editors_still_works(tmp_path):
    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        return await ana.call("POST", "/v1/assist/agent/stream", AGENT)

    status, text = run(tmp_path, scenario)
    assert status == 200 and "read_page" not in text

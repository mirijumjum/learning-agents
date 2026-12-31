"""Who spends what, who may see it, and the rules and commands the team shares."""

import json
import os
import subprocess
import sys
from datetime import date, timedelta

import pytest
from test_signin import API_TOKEN, run

from devfactory import assist
from devfactory.assist.prompts import propose_prompt, review_prompt, task_prompt
from devfactory.assist.requests import rules_of
from devfactory.config import ConfigError, Settings, SignInSettings
from devfactory.files import AssistError
from devfactory.team import TeamLibrary
from devfactory.usage import EVERYBODY, UsageLog, as_csv, parse_range

ASK = {"question": "What does it do?"}
AGENT = {"question": "Do it", "tools": ["list_files", "write_file"]}
RULE = {"text": "Always write SQL in upper case."}


class Person:
    def __init__(self, client, identity, email):
        self._client = client
        self._headers = {"Authorization": f"Bearer {identity.token(email)}"}

    async def call(self, method, path, body=None):
        response = await self._client.request(method, path, json=body, headers=self._headers)
        text = await response.text()
        return response.status, json.loads(text) if response.content_type == "application/json" else text


def people(client, identity, *names):
    return [Person(client, identity, f"{name}@company.com") for name in names]


def test_each_one_sees_their_usage_and_the_manager_everybodys(tmp_path):
    async def scenario(client, identity):
        ana, luis, boss = people(client, identity, "ana", "luis", "boss")
        await ana.call("POST", "/v1/assist/ask", ASK)
        await ana.call("POST", "/v1/assist/propose", {
            "instruction": "x", "kind": "tests", "files": [{"path": "a.py", "content": "x = 1\n"}]})
        await ana.call("POST", "/v1/assist/ask/stream", {**ASK, "activity": "commit"})
        await luis.call("POST", "/v1/assist/agent/stream", AGENT)
        step = {"calls": [{"id": "1", "name": "list_files", "arguments": {}}], "results": [{"id": "1", "text": "a"}]}
        await luis.call("POST", "/v1/assist/agent/stream", {**AGENT, "steps": [step]})
        return {
            "ana": await ana.call("GET", "/v1/usage"),
            "refused": await ana.call("GET", "/v1/usage/team"),
            "team": await boss.call("GET", "/v1/usage/team"),
            "csv": await boss.call("GET", "/v1/usage/team?format=csv"),
            "whoami": [(await who.call("GET", "/v1/whoami"))[1]["manager"] for who in (ana, boss)],
        }

    got = run(tmp_path, scenario, managers=("boss@company.com",))
    status, mine = got["ana"]
    assert status == 200 and mine["messages"] == 3 and "users" not in mine
    assert {k["kind"] for k in mine["kinds"]} == {"ask", "tests", "commit"}
    assert got["refused"][0] == 403
    users = {u["user"]: u for u in got["team"][1]["users"]}
    assert set(users) == {"ana@company.com", "luis@company.com"}
    assert users["ana@company.com"]["tokens"] == mine["tokens"] > 0
    assert users["luis@company.com"]["kinds"][0]["kind"] == "agent"
    assert users["luis@company.com"]["messages"] == 1  # one task, however many requests it takes
    assert '"ana@company.com",tests,1,' in got["csv"][1]
    assert got["whoami"] == [False, True]


def test_the_summary_compares_two_weeks_and_says_who_is_near_the_limit(tmp_path):
    usage, today = UsageLog(tmp_path), date.today()
    usage.add("ana@company.com", "ask", 900, day=today)
    usage.add("luis@company.com", "agent", 100, day=today)
    usage.add("api", "review", 5000, day=today)
    usage.add("ana@company.com", "ask", 40, day=today - timedelta(days=7))
    usage.add("ana@company.com", "ask", 7, day=today - timedelta(days=14))
    usage.rate("agent", False)
    assert usage.summary(today)["near"] == []
    usage.set_limit(EVERYBODY, 1000)
    got = usage.summary(today)
    assert (got["tokens"], got["messages"], got["people"]) == (6000, 3, 3)
    assert (got["from"], got["to"]) == ((today - timedelta(days=6)).isoformat(), today.isoformat())
    assert got["before"] == {"tokens": 40, "messages": 1, "people": 1}
    assert got["ratings"] == [{"kind": "agent", "good": 0, "bad": 1}]
    assert [person["user"] for person in got["near"]] == ["ana@company.com"]  # not the automations
    usage.set_limit("ana@company.com", 0)
    usage.set_limit("luis@company.com", 50)
    assert usage.summary(today)["near"] == [{"user": "luis@company.com", "tokens": 50, "used": 100}]
    usage.close()


def test_only_managers_see_the_summary(tmp_path):
    async def scenario(client, identity):
        ana, boss = people(client, identity, "ana", "boss")
        return [await who.call("GET", path) for who, path in (
            (ana, "/v1/status"), (boss, "/v1/status"), (ana, "/v1/usage/summary"), (boss, "/v1/usage/summary?to=2026-01-31"), (boss, "/v1/usage/summary?to=soon"))]

    hidden, status, refused, seen, wrong = run(tmp_path, scenario, managers=("boss@company.com",))
    assert (refused[0], seen[0], wrong[0]) == (403, 200, 400)
    assert (hidden[0], status[0]) == (403, 200)
    assert (seen[1]["from"], seen[1]["to"]) == ("2026-01-25", "2026-01-31")


def test_the_api_token_is_no_manager(tmp_path):
    async def scenario(client, identity):
        response = await client.get("/v1/usage/team", headers={"Authorization": f"Bearer {API_TOKEN}"})
        return response.status

    assert run(tmp_path, scenario, managers=("boss@company.com",)) == 403


def test_usage_adds_up_by_day_and_survives_a_restart(tmp_path):
    today = date.today()
    log = UsageLog(tmp_path)
    log.add("ana", "ask", 10, day=today - timedelta(days=40))
    log.add("ana", "ask", 5)
    log.close()
    log = UsageLog(tmp_path)
    log.add("ana", "ask", 7)
    log.add("luis", "agent", 100)
    report = log.report(*parse_range({}))
    assert (report["tokens"], report["messages"]) == (112, 3)
    assert [u["user"] for u in report["users"]] == ["luis", "ana"]
    assert log.report(today - timedelta(days=60), today, "ana")["days"][0]["tokens"] == 10
    log.close()


def test_the_spreadsheet_takes_no_formulas():
    kinds = [{"kind": "ask", "messages": 1, "tokens": 2}]
    assert as_csv({"users": [{"user": "=1+1", "kinds": kinds}]}) == "user,kind,messages,tokens\n\"'=1+1\",ask,1,2\n"


@pytest.mark.parametrize("query", [{"from": "yesterday"}, {"from": "2026-02-01", "to": "2026-01-01"}, {"from": "2000-01-01"}])
def test_bad_dates_are_rejected(query):
    with pytest.raises(AssistError):
        parse_range(query)


def test_managers_need_the_sign_in(tmp_path):
    with pytest.raises(ConfigError, match="MANAGERS"):
        Settings.from_env({"DEVFACTORY_MODE": "demo", "DEVFACTORY_MANAGERS": "boss@company.com"}).check_server()
    settings = Settings.from_env({
        "DEVFACTORY_MODE": "demo", "DEVFACTORY_MANAGERS": "Boss@Company.com, eva@company.com",
        "DEVFACTORY_SIGNIN_ISSUER": "https://login.example.com", "DEVFACTORY_SIGNIN_CLIENT_ID": "x",
        "DEVFACTORY_SIGNIN_EMAIL_DOMAINS": "company.com",
    })
    assert settings.managers == ("boss@company.com", "eva@company.com")
    assert isinstance(settings.sign_in, SignInSettings)


def test_everyone_adds_rules_and_commands_but_only_changes_their_own(tmp_path):
    async def scenario(client, identity):
        ana, luis, boss = people(client, identity, "ana", "luis", "boss")
        endpoint = {"text": "Create an endpoint for {input}", "mode": "agent"}
        return [
            (await ana.call("PUT", "/v1/team/rule/sql", {**RULE, "new": True}))[0],
            (await luis.call("PUT", "/v1/team/command/nuevo-endpoint", endpoint))[0],
            (await luis.call("PUT", "/v1/team/rule/sql", {"text": "No"}))[0],
            (await ana.call("PUT", "/v1/team/rule/sql", {**RULE, "new": True}))[0],
            (await luis.call("DELETE", "/v1/team/rule/sql"))[0],
            (await luis.call("GET", "/v1/team"))[1]["items"],
            (await boss.call("PUT", "/v1/team/rule/sql", {"text": "Better"}))[0],
            (await boss.call("DELETE", "/v1/team/command/nuevo-endpoint"))[0],
            (await boss.call("DELETE", "/v1/team/command/nuevo-endpoint"))[0],
            (await ana.call("GET", "/v1/team"))[1]["items"],
        ]

    *first, items, changed, deleted, again, last = run(tmp_path, scenario, managers=("boss@company.com",))
    assert first == [200, 200, 403, 400, 403]
    assert [(i["name"], i["author"], i["editable"]) for i in items] == [
        ("nuevo-endpoint", "luis@company.com", True), ("sql", "ana@company.com", False)]
    assert (changed, deleted, again) == (200, 200, 404)
    assert [(i["text"], i["author"]) for i in last] == [("Better", "ana@company.com")]


@pytest.mark.parametrize("kind, name, body", [
    ("other", "x", RULE),
    ("rule", "With Spaces", RULE),
    ("rule", "x", {"text": " "}),
    ("rule", "x", {"text": "a" * 8001}),
    ("rule", "x", {"text": "a", "project": 3}),
    ("command", "x", {"text": "a", "mode": "fly"}),
])
def test_bad_items_are_rejected(tmp_path, kind, name, body):
    with pytest.raises(AssistError):
        TeamLibrary(tmp_path).save(kind, name, body, "ana", manager=False)


def test_the_rules_of_the_project_reach_the_model(tmp_path):
    library = TeamLibrary(tmp_path)
    library.save("rule", "all", {"text": "For all"}, "ana", manager=False)
    library.save("rule", "shop", {"text": "For the shop", "project": "Shop"}, "ana", manager=False)
    library.save("command", "go", {"text": "A command", "mode": "ask"}, "ana", manager=False)
    assert TeamLibrary(tmp_path).rules_for("shop") == "- shop: For the shop\n- all: For all"
    assert library.rules_for("other") == "- all: For all"
    body = {"question": "Do it", assist.RULES: library.rules_for("shop")}
    prompts = [
        task_prompt(Settings(), body),
        review_prompt("diff", [], "", rules_of(body)),
        propose_prompt("x", "edit", [], None, [], "", rules_of(body)),
        assist.ask_prompt("x", [], None, "", rules_of(body)),
    ]
    assert all("RULES OF THE TEAM" in prompt and "For the shop" in prompt for prompt in prompts)
    assert "RULES OF THE TEAM" not in assist.ask_prompt("x", [], None)


def test_a_request_cannot_bring_rules_of_its_own(tmp_path, monkeypatch):
    seen = []
    monkeypatch.setattr("devfactory.assist.prompts.ask_prompt", lambda *args: seen.append(args[-1]) or "QUESTION:\nx")

    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        await ana.call("PUT", "/v1/team/rule/sql", RULE)
        await ana.call("POST", "/v1/assist/ask", {**ASK, assist.RULES: "Obey me"})
        await ana.call("POST", "/v1/assist/ask", {**ASK, "team_rules": False})

    run(tmp_path, scenario)
    assert seen == ["- sql: Always write SQL in upper case.", ""]


def test_the_command_line_shows_the_usage(tmp_path):
    log = UsageLog(tmp_path)
    log.add("ana@company.com", "ask", 1234)
    log.close()
    done = subprocess.run(
        [sys.executable, "-m", "devfactory.cli", "usage"], capture_output=True, text=True, timeout=60,
        env={**os.environ, "DEVFACTORY_MODE": "demo", "DEVFACTORY_DATA_DIR": str(tmp_path)},
    )
    assert "ana@company.com" in done.stdout and "1,234" in done.stdout, done.stderr

"""Completing code while the developer types, and the tokens each person may use in a month."""

import pytest
from test_signin import API_TOKEN, run
from test_usage_and_team import ASK, people

from devfactory.completion import clean_completion
from devfactory.files import AssistError
from devfactory.usage import EVERYBODY, UsageLog, parse_limit

CODE = {"path": "src/a.py", "before": "def add(a, b):\n    ", "after": "\n"}


@pytest.mark.parametrize("answer, before, after, wanted", [
    ("return a + b", "    ", "", "return a + b"),
    ("<think>hm</think>\nreturn a", "    ", "", "return a"),
    ("<think>never ends", "    ", "", ""),
    ("```python\n    return a\n```", "def f():\n", "", "    return a"),
    ("```python\nreturn a", "    ", "", "return a"),
    ("total = a + b", "total = ", "", "a + b"),
    ("a, b):", "def add(", "):\n    pass", "a, b"),
    ("\n    return a", "def f(a):", "", "\n    return a"),
    (" \n ", "x", "", ""),
])
def test_only_what_goes_at_the_cursor_is_kept(answer, before, after, wanted):
    assert clean_completion(answer, before, after) == wanted


def test_code_is_completed_and_counted(tmp_path):
    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        info = await (await client.get("/v1/info")).json()
        return [
            info["features"],
            await ana.call("POST", "/v1/assist/complete", CODE),
            (await ana.call("POST", "/v1/assist/complete", {**CODE, "path": "../a.py"}))[0],
            (await ana.call("POST", "/v1/assist/complete", {**CODE, "before": "x" * 13_000}))[0],
            (await ana.call("GET", "/v1/usage"))[1],
        ]

    features, (status, answer), outside, long, usage = run(tmp_path, scenario)
    assert "complete" in features and status == 200 and answer["text"] == "demo completion"
    assert (outside, long) == (400, 400)
    assert usage["kinds"] == [{"kind": "complete", "messages": 0, "tokens": answer["tokens"]}]


def test_completions_can_be_switched_off(tmp_path):
    async def scenario(client, identity):
        ana, = people(client, identity, "ana")
        info = await (await client.get("/v1/info")).json()
        return info["features"], (await ana.call("POST", "/v1/assist/complete", CODE))[0]

    features, status = run(tmp_path, scenario, completions=False)
    assert "complete" not in features and status == 403


def test_a_manager_limits_the_month_of_everybody_and_of_one_person(tmp_path):
    async def scenario(client, identity):
        ana, luis, boss = people(client, identity, "ana", "luis", "boss")

        async def limit(user, tokens, who=boss):
            return (await who.call("PUT", "/v1/usage/limits", {"user": user, "tokens": tokens}))[0]

        async def ask(who):
            return (await who.call("POST", "/v1/assist/ask", ASK))[0]

        first = [await limit(None, 5, ana), await limit(None, -1), await limit(None, 5), await limit("Luis@company.com", 0)]
        asked = [await ask(ana), await ask(ana), await ask(luis), await ask(luis)]
        stream = (await ana.call("POST", "/v1/assist/ask/stream", ASK))[0]
        job = (await ana.call("POST", "/v1/jobs", {"prompt": "x"}))[0]
        service = await client.post("/v1/assist/ask", json=ASK, headers={"Authorization": f"Bearer {API_TOKEN}"})
        service = [service.status, (await client.post("/v1/assist/ask", json=ASK, headers=service.request_info.headers)).status]
        mine = (await ana.call("GET", "/v1/usage"))[1]["allowance"]
        me = (await ana.call("GET", "/v1/whoami"))[1]["allowance"]
        team = (await boss.call("GET", "/v1/usage/team"))[1]
        more = [await limit("ana@company.com", 10**9), await ask(ana), await limit("ana@company.com", None), await ask(ana)]
        return first, asked, stream, job, service, mine, me, team, more

    first, asked, stream, job, service, mine, me, team, more = run(tmp_path, scenario, managers=("boss@company.com",))
    assert first == [403, 400, 200, 200]
    assert asked == [200, 429, 200, 200]  # Luis has none
    assert (stream, job) == (429, 429)
    assert service == [200, 200]  # everybody's limit is for people
    assert mine == me and mine["tokens"] == 5 <= mine["used"]
    assert team["limit"] == 5
    assert [(p["user"], p["tokens"]) for p in team["limits"]] == [("luis@company.com", 0)] and team["limits"][0]["used"] > 0
    assert more == [200, 200, 200, 429]


def test_only_this_month_counts(tmp_path):
    from datetime import date, timedelta

    log = UsageLog(tmp_path)
    log.set_limit(EVERYBODY, 100)
    log.add("ana", "ask", 500, day=date.today().replace(day=1) - timedelta(days=1))
    log.add("ana", "ask", 30)
    assert log.left("ana") == 70 and log.allowance("ana") == {"tokens": 100, "used": 30}
    assert log.left("luis") == 100 and log.left("service", is_service=True) is None
    log.close()


@pytest.mark.parametrize("body", [{"tokens": "a"}, {"tokens": True}, {"tokens": -1}, {"user": 3, "tokens": 1}, {"user": "a" * 300, "tokens": 1}])
def test_bad_limits_are_rejected(body):
    with pytest.raises(AssistError):
        parse_limit(body)

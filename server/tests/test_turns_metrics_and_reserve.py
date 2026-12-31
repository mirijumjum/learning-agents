"""Fragments in proposals, turns, metrics, the reserve model and the cleaning of old tasks."""

import asyncio
import dataclasses
import json
from datetime import datetime, timedelta, timezone

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from devfactory import assist
from devfactory.assist import SourceFile
from devfactory.assist.answers import parse_proposal
from devfactory.assist.models import Change
from devfactory.assist.prompts import propose_prompt
from devfactory.auth import Caller
from devfactory.backends import create_client_factory
from devfactory.config import ConfigError, LocalSettings, ModelNames, Settings, SignInSettings
from devfactory.files import FileProtocolError
from devfactory.jobs import JobStore
from devfactory.metrics import Metrics
from devfactory.server import create_app
from devfactory.turns import Turns

FILE = SourceFile("Src/calc.py", "def add(a, b):\n    return a - b\n\n\ndef sub(a, b):\n    return a - b\n")


def edit(*pairs: tuple[str, str], path: str = "src/calc.py") -> str:
    body = "".join(f"=== OLD ===\n{old}\n=== NEW ===\n{new}\n" if new else f"=== OLD ===\n{old}\n=== NEW ===\n" for old, new in pairs)
    return f"SUMMARY:\nDone.\n\n=== EDIT: {path} ===\n{body}=== END EDIT ===\n"


# --- Fragments ---------------------------------------------------------------------
def test_an_edit_changes_only_its_lines():
    change, = parse_proposal(edit(("def add(a, b):\n    return a - b", "def add(a, b):\n    return a + b")), [FILE]).changes
    assert (change.path, change.action) == ("Src/calc.py", "modify")
    assert change.content == FILE.content.replace("a - b", "a + b", 1)


def test_several_edits_are_looked_for_in_the_file_as_it_was():
    answer = edit(("def sub(a, b):", "def minus(a, b):"), ("def add(a, b):", "def sub(a, b):\n    # adds"), ("", ""))
    with pytest.raises(FileProtocolError, match="empty"):
        parse_proposal(answer, [FILE])
    change, = parse_proposal(edit(("def sub(a, b):", "def minus(a, b):"), ("def add(a, b):", "def sub(a, b):\n    # adds")), [FILE]).changes
    assert change.content == "def sub(a, b):\n    # adds\n    return a - b\n\n\ndef minus(a, b):\n    return a - b\n"


def test_an_edit_can_remove_lines_and_forgives_spaces_at_the_end():
    change, = parse_proposal(edit(("one", "")), [SourceFile("src/calc.py", "one  \ntwo\n")]).changes
    assert change.content == "two\n"


@pytest.mark.parametrize("answer, reason", [
    (edit(("    return a - b", "    return 0")), "is in 2 places"),
    (edit(("return a * b", "x")), "is not in the file"),
    (edit(("def add(a, b):", "x"), path="other.py"), "not one of the files"),
    (edit(("def add(a, b):\n    return a - b", "x"), ("    return a - b\n\n", "y")), "same lines"),
    ("=== FILE: src/calc.py ===\nx\n=== END FILE ===\n" * 2, "appears twice"),
    ("=== EDIT: src/calc.py ===\n=== OLD ===\nx\n=== NEW ===\ny", "not closed"),
    ("=== EDIT: src/calc.py ===\nreturn 0\n=== END EDIT ===", "must be pairs"),
])
def test_an_edit_that_is_not_clear_changes_nothing(answer, reason):
    with pytest.raises(FileProtocolError, match=reason):
        parse_proposal(answer, [FILE])


def test_several_blocks_of_a_file_are_one_change():
    first, second = ("def add(a, b):", "def plus(a, b):"), ("def sub(a, b):", "def minus(a, b):")
    change, = parse_proposal(edit(first) + edit(second), [FILE]).changes
    assert change.content == FILE.content.replace("add", "plus").replace("sub", "minus")
    change, = parse_proposal(edit(first) + "=== FILE: src/calc.py ===\nwhole = 1\n=== END FILE ===\n", [FILE]).changes
    assert change.content == "whole = 1\n"


def test_what_is_inside_a_file_is_code():
    body = "=== DELETE: src/calc.py ===\n=== OLD ===\n"
    change, = parse_proposal(f"=== FILE: notes.md ===\n{body}=== END FILE ===", [FILE]).changes
    assert change == Change("notes.md", "create", body, change.diff)


def test_what_is_asked_goes_last_so_the_start_is_the_same():
    files = [SourceFile("a.cs", "x\n")]
    first, second = (assist.ask_prompt(q, files, None, "guide", "rules") for q in ("Why?", "How?"))
    assert first[:-4] == second[:-4] and first.endswith("Why?")
    assert propose_prompt("Do it", "edit", files, None, [], "guide", "rules").startswith(first[: first.index("PROJECT GUIDE") - 50][:20])


# --- Turns -------------------------------------------------------------------------
def test_a_person_cannot_take_every_place_and_who_has_least_goes_first():
    async def scenario():
        turns, order, release = Turns(3, 2), [], asyncio.Event()

        async def work(person):
            async with turns.turn(person):
                order.append(person)
                await release.wait()

        tasks = [asyncio.create_task(work(person)) for person in ("ana", "ana", "ana", "ana", "luis", "eva")]
        await asyncio.sleep(0.01)
        started = list(order), turns.running, turns.waiting
        release.set()
        await asyncio.gather(*tasks)
        return started, order, turns

    started, order, turns = asyncio.run(scenario())
    assert started == (["ana", "ana", "luis"], 3, 3)
    assert sorted(order) == ["ana"] * 4 + ["eva", "luis"] and order[3] == "eva"
    assert (turns.running, turns.waiting) == (0, 0)


def test_who_stops_waiting_or_working_leaves_the_place():
    async def scenario():
        turns, told = Turns(1, 1), []

        async def tell():
            told.append(True)

        async def work():
            async with turns.turn("ana", tell):
                await asyncio.sleep(60)

        running, waiting = asyncio.create_task(work()), asyncio.create_task(work())
        await asyncio.sleep(0.01)
        for task in (waiting, running):
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        async with turns.turn("luis"):
            return told, turns.running, turns.waiting

    assert asyncio.run(scenario()) == ([True], 1, 0)


def test_the_most_for_each_person():
    signed = SignInSettings(issuer="https://x")
    assert Settings(assist_concurrency=4).assist_per_person == 4, "nobody can be told apart"
    assert Settings(assist_concurrency=4, sign_in=signed).assist_per_person == 3
    assert Settings(assist_concurrency=1, sign_in=signed).assist_per_person == 1
    assert Settings.from_env({"DEVFACTORY_ASSIST_PER_PERSON": "2", "DEVFACTORY_SIGNIN_ISSUER": "https://x"}).assist_per_person == 2
    with pytest.raises(ConfigError):
        Settings(assist_per_person_or_auto=-1).check_server()


class SlowModelServer:
    """Answers when it is told to; or fails."""

    def __init__(self) -> None:
        self.go = asyncio.Event()
        self.status = 200
        self.asked: list[str] = []

    async def chat(self, request: web.Request) -> web.StreamResponse:
        body = await request.json()
        self.asked.append(body["model"])
        if body["model"] == "usual" and self.status != 200:
            return web.json_response({"error": {"message": "broken"}}, status=self.status)
        await self.go.wait()
        message = {"role": "assistant", "content": f"from {body['model']}"}
        common = {"id": "1", "created": 0, "model": body["model"]}
        if not body.get("stream"):
            return web.json_response({**common, "object": "chat.completion", "choices": [{"index": 0, "message": message, "finish_reason": "stop"}]})
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        chunk = {**common, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": message}]}
        await response.write(f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode())
        return response


def with_model(tmp_path, scenario, **changes):
    """Runs scenario(client of the DevFactory server, stand-in for the model server)."""

    async def main():
        fake = SlowModelServer()
        app = web.Application()
        app.add_routes([web.post("/v1/chat/completions", fake.chat)])
        async with TestServer(app) as models:
            local = LocalSettings(url=str(models.make_url("/v1")), models=ModelNames("usual"), reserve_model="reserve")
            settings = Settings(mode="local", local=local, data_dir=tmp_path, **changes)
            async with TestClient(TestServer(create_app(settings))) as client:
                return await scenario(client, fake)

    return asyncio.run(main())


def lines(text: str) -> list[dict]:
    return [json.loads(line) for line in text.splitlines()]


def test_who_waits_is_told(tmp_path):
    async def scenario(client, fake):
        accept = {"Accept": "application/json, application/x-ndjson"}
        first = asyncio.create_task(client.post("/v1/assist/ask", json={"question": "one"}, headers=accept))
        while not fake.asked:
            await asyncio.sleep(0.01)
        second = await client.post("/v1/assist/ask", json={"question": "two"}, headers=accept)
        stream = await client.post("/v1/assist/ask/stream", json={"question": "three"})
        old = asyncio.create_task(client.post("/v1/assist/ask", json={"question": "four"}))
        wrong = await client.post("/v1/assist/ask", json={}, headers=accept)
        await asyncio.sleep(0.05)
        now = await (await client.get("/v1/metrics")).text()
        fake.go.set()
        first, old = await first, await old
        return first.content_type, second.content_type, lines(await second.text()), lines(await stream.text()), await old.json(), lines(await wrong.text()), now

    first, kind, second, stream, old, wrong, now = with_model(tmp_path, scenario, assist_concurrency=1)
    assert first == "application/json" and kind == "application/x-ndjson"
    assert second[:2] == [{"waiting": True}, {"waiting": False}] and second[2]["result"]["answer"] == "from usual"
    assert stream[:2] == [{"waiting": True}, {"waiting": False}] and stream[-1]["done"] is True
    assert old["answer"] == "from usual", "who does not know about it gets the usual answer"
    assert wrong[-1]["status"] == 400
    assert "devfactory_running 1\n" in now and "devfactory_waiting 4\n" in now


# --- The reserve model and the metrics -----------------------------------------------
@pytest.mark.parametrize("path", ["/v1/assist/ask", "/v1/assist/ask/stream"])
def test_the_reserve_model_answers_when_the_usual_one_fails(tmp_path, path):
    async def scenario(client, fake):
        fake.go.set()
        fake.status = 401
        texts = [await (await client.post(path, json={"question": "hi"})).text() for _ in range(2)]
        return texts, fake.asked, await (await client.get("/v1/metrics")).text()

    texts, asked, metrics = with_model(tmp_path, scenario)
    assert all("from reserve" in text for text in texts)
    assert asked == ["usual", "reserve", "reserve"], "for a while the reserve goes first"
    assert 'devfactory_model_calls_total{model="usual",outcome="error"} 1' in metrics
    assert 'devfactory_model_reserve_total{model="usual"} 2' in metrics
    assert 'devfactory_requests_total{kind="ask",outcome="ok"} 2' in metrics


def test_the_status_says_the_same_for_people(tmp_path):
    async def scenario(client, fake):
        fake.go.set()
        fake.status = 401
        await client.post("/v1/assist/ask", json={"question": "hi"})
        await client.post("/v1/assist/ask", json={})
        return await (await client.get("/v1/status")).json(), (await (await client.get("/v1/info")).json())["features"]

    status, features = with_model(tmp_path, scenario)
    assert "status" in features
    assert (status["running"], status["waiting"], status["jobs"]) == (0, 0, 0)
    kind, = status["kinds"]
    assert (kind["kind"], kind["ok"], kind["failed"]) == ("ask", 1, 1) and kind["seconds"] >= 0
    assert {m["model"]: (m["ok"], m["failed"], m["reserve"]) for m in status["models"]} == {"usual": (0, 1, 1), "reserve": (1, 0, 0)}
    assert len(status["hours"]) == 24 and status["hours"][-1] | {"hour": ""} == {"hour": "", "ok": 1, "failed": 1}


def test_the_hours_of_the_status_move_on():
    now = [datetime(2026, 12, 29, 10, 30, tzinfo=timezone.utc)]
    metrics = Metrics(lambda: now[0])
    metrics.count("devfactory_requests_total", kind="ask", outcome="ok")
    now[0] += timedelta(hours=23)
    metrics.count("devfactory_requests_total", kind="ask", outcome="cancelled")
    metrics.count("devfactory_requests_total", kind="ask", outcome="error")
    hours = metrics.summary()["hours"]
    assert (hours[0]["ok"], hours[-1]["failed"], sum(h["ok"] + h["failed"] for h in hours)) == (1, 1, 2)
    now[0] += timedelta(hours=1)
    metrics.count("devfactory_requests_total", kind="ask", outcome="ok")
    summary = metrics.summary()
    assert [(h["ok"], h["failed"]) for h in summary["hours"]][-2:] == [(0, 1), (1, 0)] and summary["hours"][0]["ok"] == 0
    assert summary["kinds"] == [{"kind": "ask", "ok": 2, "failed": 1, "seconds": 0.0, "waited": 0.0}]


def test_a_wrong_request_does_not_go_to_the_reserve(tmp_path):
    async def scenario(client, fake):
        fake.go.set()
        fake.status = 400
        return (await client.post("/v1/assist/ask", json={"question": "hi"})).status, fake.asked

    assert with_model(tmp_path, scenario) == (502, ["usual"])


def test_the_reserve_can_be_another_machine_and_does_not_get_the_key():
    values = {"DEVFACTORY_MODE": "local", "DEVFACTORY_LOCAL_MODEL_STRONG": "a", "DEVFACTORY_LOCAL_API_KEY": "k", "DEVFACTORY_LOCAL_MODEL_RESERVE": "b"}
    same = Settings.from_env(values).local
    other = Settings.from_env({**values, "DEVFACTORY_LOCAL_RESERVE_URL": "http://other:8000"}).local
    assert (same.reserve_url, same.reserve_api_key) == (same.url, "k")
    assert (other.reserve_url, other.reserve_api_key) == ("http://other:8000/v1", "")
    with pytest.raises(ConfigError, match="MODEL_RESERVE"):
        dataclasses.replace(other, reserve_model="").check()


def test_without_a_reserve_nor_metrics_the_client_is_the_one_of_the_mode():
    settings = Settings(mode="local", local=LocalSettings(models=ModelNames("a")))
    assert type(create_client_factory(settings)("assist_ask")).__name__ == "OpenAIChatCompletionClient"


def test_the_metrics_are_for_managers_and_programs(tmp_path, monkeypatch):
    async def ask(name, is_service):
        monkeypatch.setattr(Settings, "check_server", lambda self: None)  # managers without a sign-in, only here
        app = create_app(Settings(data_dir=tmp_path, managers=("ana@x.com",)))
        monkeypatch.setattr("devfactory.auth.SERVICE", Caller(name, is_service))
        async with TestClient(TestServer(app)) as client:
            return (await client.get("/v1/metrics")).status

    people = [("ana@x.com", False), ("luis@x.com", False), ("service", True)]
    assert [asyncio.run(ask(*who)) for who in people] == [200, 403, 200]


def test_the_format_of_the_metrics():
    metrics = Metrics()
    for seconds in (0.2, 3, 9999):
        metrics.time("devfactory_wait_seconds", seconds, kind='a"b')
    text = metrics.text({"devfactory_waiting": 2})
    assert 'devfactory_wait_seconds_bucket{kind="a\\"b",le="0.5"} 1\n' in text
    assert 'le="5"} 2\n' in text and 'le="+Inf"} 3\n' in text and "devfactory_waiting 2\n" in text


# --- Old tasks ----------------------------------------------------------------------
def test_old_finished_tasks_are_deleted(tmp_path):
    def job(letter, status, days):
        when = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="seconds")
        return {"id": letter * 32, "status": status, "created": when, "finished": when if status == "done" else None, "user": "u", "prompt": "p" * 999, "languages": []}

    store = JobStore(tmp_path)
    for item in (job("a", "done", 100), job("b", "done", 10), job("c", "queued", 100)):
        store.save(item)
    assert store.delete_older(90) == 1
    assert [j["id"][0] for j in store.all()] == ["c", "b"] or [j["id"][0] for j in store.all()] == ["b", "c"]
    assert not store.path("a" * 32).exists()
    again = JobStore(tmp_path).all()
    assert [j["id"][0] for j in again] == ["c", "b"] and len(again[0]["prompt"]) == 300

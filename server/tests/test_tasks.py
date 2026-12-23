import asyncio
import dataclasses
import io
import zipfile

import pytest
from aiohttp.test_utils import TestClient, TestServer

from devfactory.agents import BudgetExceeded
from devfactory.backends import create_client_factory
from devfactory.config import ConfigError, Settings, parse_languages
from devfactory.files import FileProtocolError, parse_files, public_api
from devfactory.jobs import JobStore
from devfactory.server import create_app
from devfactory.workflow import run_job, uncovered_criteria

TOKEN = "t" * 32


def settings(tmp_path, **changes) -> Settings:
    base = Settings(mode="demo", data_dir=tmp_path, translate_to=("en", "fr"))
    return dataclasses.replace(base, **changes)


def run(tmp_path, **changes):
    config = settings(tmp_path, **changes)
    return asyncio.run(run_job("add numbers", config, create_client_factory(config), tmp_path / "job", lambda _: None))


def test_full_chain_fixes_the_bug_and_writes_everything(tmp_path):
    result = run(tmp_path, sandbox="local")

    assert (result.status, result.rounds, result.uncovered) == ("passed", 1, [])
    project = tmp_path / "job" / "project"
    for path in ("app/core.py", "tests/unit/test_core.py", "tests/integration/test_main.py", "tests/e2e/test_cli.py"):
        assert (project / path).exists(), path
    for language in ("es", "en", "fr"):
        assert (project / "docs" / language / "user-guide.md").exists()
        assert (project / "docs" / language / "technical.md").exists()
    assert "AC-1" in (tmp_path / "job" / "task.txt").read_text(encoding="utf-8")


def test_sandbox_off_never_claims_tests_passed(tmp_path):
    assert run(tmp_path, sandbox="off").status == "not_executed"


def test_failing_tests_are_reported_when_rounds_run_out(tmp_path):
    assert run(tmp_path, sandbox="local", max_fix_rounds=0).status == "tests_failed"


def test_token_ceiling_stops_the_job(tmp_path):
    with pytest.raises(Exception) as error:
        run(tmp_path, max_tokens_per_job=1)
    assert isinstance(error.value, BudgetExceeded) or "budget" in str(error.value).lower()


@pytest.mark.parametrize("path", ["../evil.py", "/etc/passwd", "app/../x.py", "tests/unit/x.py", "app/.env"])
def test_agents_cannot_write_outside_their_folder(path):
    with pytest.raises(FileProtocolError):
        parse_files(f"=== FILE: {path} ===\nx = 1\n=== END FILE ===", "app/")


def test_extra_files_are_dropped_not_written():
    answer = (
        "=== FILE: app/a.py ===\nx = 1\n=== END FILE ===\n"
        "=== FILE: tests/e2e/test_a.py ===\ny = 2\n=== END FILE ==="
    )
    assert list(parse_files(answer, "app/")) == ["app/a.py"]


def test_cut_off_answer_is_rejected():
    answer = "=== FILE: app/a.py ===\nx = 1\n=== END FILE ===\n=== FILE: app/b.py ===\ny ="
    with pytest.raises(FileProtocolError):
        parse_files(answer, "app/")


def test_testers_see_signatures_not_implementation():
    api = public_api({"app/core.py": 'def add(a: int, b: int) -> int:\n    """Sum."""\n    return a + b\n'})
    assert "def add(a: int, b: int) -> int" in api
    assert "return a + b" not in api


def test_uncovered_criteria():
    task = "AC-1: x\nAC-2: y\nAC-10: z"
    assert uncovered_criteria(task, {"t": "def test_ac10_z(): pass\ndef test_ac_2(): pass"}) == ["AC-1"]


def test_unknown_language_is_rejected():
    with pytest.raises(ConfigError):
        parse_languages("en,../..")


@pytest.mark.parametrize("changes", [{"api_token": ""}, {"api_token": TOKEN, "sandbox": "local"}])
def test_unsafe_network_server_does_not_start(tmp_path, changes):
    with pytest.raises(ConfigError):
        create_app(settings(tmp_path, host="0.0.0.0", **changes))


def test_http_api(tmp_path):
    async def scenario():
        app = create_app(settings(tmp_path, api_token=TOKEN))
        auth = {"Authorization": f"Bearer {TOKEN}"}
        async with TestClient(TestServer(app)) as client:
            assert (await client.get("/healthz")).status == 200
            assert (await client.post("/v1/jobs", json={"prompt": "x"})).status == 401
            assert (await client.post("/v1/jobs", json={}, headers=auth)).status == 400
            assert (await client.get("/v1/jobs/..%2F..", headers=auth)).status == 404

            created = await client.post("/v1/jobs", json={"prompt": "add", "languages": ["de"]}, headers=auth)
            assert created.status == 202
            job_id = (await created.json())["id"]
            for _ in range(200):
                job = await (await client.get(f"/v1/jobs/{job_id}", headers=auth)).json()
                if job["status"] in ("done", "error"):
                    break
                await asyncio.sleep(0.05)
            assert job["status"] == "done", job

            download = await client.get(f"/v1/jobs/{job_id}/artifacts.zip", headers=auth)
            names = zipfile.ZipFile(io.BytesIO(await download.read())).namelist()
            assert "task.txt" in names and "project/docs/de/user-guide.md" in names
            assert "job.json" not in names

    asyncio.run(scenario())


def test_kill_switch(tmp_path):
    async def scenario():
        async with TestClient(TestServer(create_app(settings(tmp_path, enabled=False)))) as client:
            assert (await client.post("/v1/jobs", json={"prompt": "x"})).status == 503

    asyncio.run(scenario())


def test_jobs_survive_a_restart(tmp_path):
    """Queued jobs run after it; the one that was running is reported as lost."""
    store = JobStore(tmp_path)
    for letter, status in (("a", "queued"), ("b", "running")):
        store.save({"id": letter * 32, "status": status, "created": letter, "user": "ana@company.com",
                    "prompt": "add", "languages": [], "progress": []})

    async def scenario():
        async with TestClient(TestServer(create_app(settings(tmp_path)))):
            for _ in range(200):
                if store.load("a" * 32)["status"] in ("done", "error"):
                    break
                await asyncio.sleep(0.05)

    asyncio.run(scenario())
    assert store.load("a" * 32)["status"] == "done"
    assert "restarted" in store.load("b" * 32)["error"]

"""server/deploy: patolink-action against the real API (demo mode) and a stand-in for GitHub,
plus checks of the services, the scripts and the workflows."""

import asyncio
import dataclasses
import importlib.util
import re
import socket
import subprocess
import threading
from pathlib import Path

import pytest
import yaml
from aiohttp import web

from patolink.config import ConfigError, Settings
from patolink.server import create_app

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"
TOKEN = "t" * 40
CS = "namespace Demo;\n\npublic static class Calc\n{\n    public static int Add(int a, int b) => a - b;\n}\n"

spec = importlib.util.spec_from_file_location("patolink_action", DEPLOY / "github" / "patolink_action.py")
action = importlib.util.module_from_spec(spec)
spec.loader.exec_module(action)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class FakeGitHub:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict]] = []
        self.reject_inline = False

    async def handle(self, request: web.Request) -> web.Response:
        body = await request.json() if request.can_read_body else {}
        self.calls.append((request.method, request.path, body))
        if request.headers.get("Authorization") != "Bearer gh-token":
            return web.json_response({"message": "Bad credentials"}, status=401)
        if request.path.endswith("/reviews"):
            if self.reject_inline and body.get("comments"):
                return web.json_response({"message": "line must be part of the diff"}, status=422)
            return web.json_response({"id": 1})
        if request.path.endswith("/pulls"):
            return web.json_response({"number": 9, "html_url": "https://github.example/acme/app/pull/9"})
        return web.json_response({}, status=404)


@pytest.fixture
def services(tmp_path, monkeypatch):
    """The Patolink API and the GitHub stand-in, on real ports in a background loop."""
    settings = dataclasses.replace(
        Settings(mode="demo", data_dir=tmp_path / "data"), api_token=TOKEN
    )
    github = FakeGitHub()
    gh_app = web.Application()
    gh_app.router.add_route("*", "/{tail:.*}", github.handle)
    loop = asyncio.new_event_loop()
    ports = {"api": free_port(), "gh": free_port()}
    runners = []

    async def start():
        for app, port in ((create_app(settings), ports["api"]), (gh_app, ports["gh"])):
            runner = web.AppRunner(app)
            await runner.setup()
            await web.TCPSite(runner, "127.0.0.1", port).start()
            runners.append(runner)

    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    asyncio.run_coroutine_threadsafe(start(), loop).result(30)
    monkeypatch.setenv("PATOLINK_URL", f"http://127.0.0.1:{ports['api']}")
    monkeypatch.setenv("PATOLINK_API_TOKEN", TOKEN)
    monkeypatch.setenv("GITHUB_API_URL", f"http://127.0.0.1:{ports['gh']}")
    monkeypatch.setenv("GITHUB_TOKEN", "gh-token")
    monkeypatch.setenv("GITHUB_REPOSITORY", "acme/app")
    monkeypatch.setenv("GITHUB_RUN_ID", "4242")
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary.md"))
    yield github
    for runner in runners:
        asyncio.run_coroutine_threadsafe(runner.cleanup(), loop).result(30)
    loop.call_soon_threadsafe(loop.stop)
    thread.join(10)


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def repo(tmp_path, monkeypatch):
    """A checkout with an 'origin' remote, like actions/checkout leaves it."""
    remote = tmp_path / "remote.git"
    work = tmp_path / "work"
    git(tmp_path, "init", "--bare", "-q", "-b", "main", str(remote))
    git(tmp_path, "init", "-q", "-b", "main", str(work))
    for key, value in (("user.name", "dev"), ("user.email", "dev@example.com"), ("core.autocrlf", "false")):
        git(work, "config", key, value)
    (work / "src").mkdir()
    (work / "src" / "Calc.cs").write_text(CS, encoding="utf-8")
    (work / "README.md").write_text("demo\n", encoding="utf-8")
    git(work, "add", ".")
    git(work, "commit", "-qm", "base")
    git(work, "remote", "add", "origin", str(remote))
    git(work, "push", "-q", "origin", "main")
    monkeypatch.chdir(work)
    return work, remote


def test_health(services, repo, capsys):
    assert action.main(["health"]) == 0
    assert '"user": "service"' in capsys.readouterr().out


def test_review_comments_on_the_pull_request(services, repo, tmp_path):
    work, _ = repo
    base = git(work, "rev-parse", "HEAD")
    (work / "src" / "Calc.cs").write_text(CS.replace("namespace Demo;", "namespace Demo.Math;"), encoding="utf-8")
    git(work, "commit", "-qam", "change")
    head = git(work, "rev-parse", "HEAD")

    assert action.main(["review", "--base", base, "--head", head, "--pr", "7"]) == 0

    method, path, body = services.calls[-1]
    assert (method, path) == ("POST", "/repos/acme/app/pulls/7/reviews")
    assert body["commit_id"] == head and body["event"] == "COMMENT"
    assert body["body"].startswith(action.MARKER) and "Demo review" in body["body"]
    # The demo's finding is on line 1 of the changed file, which is in the diff: an inline comment.
    assert body["comments"] == [{"path": "src/Calc.cs", "line": 1, "side": "RIGHT", "body": "**warning**: Demo finding"}]
    assert "Patolink review" in (tmp_path / "summary.md").read_text(encoding="utf-8")


def test_review_falls_back_to_a_plain_comment(services, repo):
    work, _ = repo
    base = git(work, "rev-parse", "HEAD")
    (work / "src" / "Calc.cs").write_text("// header\n" + CS, encoding="utf-8")
    git(work, "commit", "-qam", "change")
    services.reject_inline = True

    assert action.main(["review", "--base", base, "--head", "HEAD", "--pr", "7"]) == 0
    reviews = [body for _, path, body in services.calls if path.endswith("/reviews")]
    assert [len(r["comments"]) for r in reviews] == [1, 0]


def file_diff(path: str, *hunks: str) -> str:
    return f"diff --git a/{path} b/{path}\n--- a/{path}\n+++ b/{path}\n" + "".join(hunks)


def test_a_long_diff_is_shared_out_without_losing_anything():
    hunks = [f"@@ -{n},1 +{n},1 @@\n-{'a' * 60}\n+{'b' * 60}\n" for n in (1, 50, 90)]
    small, big = file_diff("a.cs", hunks[0]), file_diff("b.cs", *hunks)
    assert action.split_diff(small + big, 10_000) == [(["a.cs", "b.cs"], small + big)]
    parts = action.split_diff(small + big, 380)
    assert [paths for paths, _ in parts] == [["a.cs"], ["b.cs"], ["b.cs"]]
    assert all(len(text) <= 380 for _, text in parts)
    joined = "".join(text for _, text in parts)
    assert all(hunk in joined for hunk in hunks)
    assert action.new_lines(parts[2][1]) == {"b.cs": {90}}, "each part keeps the line numbers of the file"


def test_a_change_that_never_fits_is_cut(capsys):
    (paths, text), = action.split_diff(file_diff("a.cs", "@@ -1 +1,99 @@\n" + "+line\n" * 99), 200)
    assert paths == ["a.cs"] and len(text) <= 200 and "::warning::" in capsys.readouterr().out


def test_deleted_and_renamed_files_have_their_name():
    assert action._path_of("diff --git a/x.cs b/x.cs\ndeleted file\n--- a/x.cs\n+++ /dev/null\n") == "x.cs"
    assert action._path_of("diff --git a/x.cs b/y z.cs\nrename from x.cs\nrename to y z.cs\n") == "y z.cs"


def test_a_large_pull_request_is_reviewed_in_parts(services, repo):
    work, _ = repo
    base = git(work, "rev-parse", "HEAD")
    for name in ("a", "b", "c"):
        (work / f"{name}.txt").write_text(f"{name}\n" * 100, encoding="utf-8")
    git(work, "add", ".")
    git(work, "commit", "-qm", "three files")
    assert action.main(["review", "--base", base, "--head", "HEAD", "--pr", "7", "--max-chars", "600", "--max-parts", "2"]) == 0
    body = services.calls[-1][2]
    assert body["body"].count("Demo review") == 2 and [c["path"] for c in body["comments"]] == ["a.txt", "b.txt"]
    assert "Not reviewed, or not whole: `c.txt`" in body["body"]


def test_propose_pushes_a_branch_and_opens_a_draft_pull_request(services, repo):
    work, remote = repo

    assert action.main(["propose", "--instruction", "Fix Add\nso it adds", "--files", "src/*.cs", "--kind", "fix", "--base", "main"]) == 0

    branch = "patolink/4242"
    content = git(remote, "show", f"{branch}:src/Calc.cs")
    assert content.endswith("// changed by the demo")
    assert git(remote, "log", "-1", "--format=%an|%s", branch) == "github-actions[bot]|Patolink: Fix Add"
    method, path, body = services.calls[-1]
    assert (method, path) == ("POST", "/repos/acme/app/pulls")
    assert (body["head"], body["base"], body["draft"]) == (branch, "main", True)
    assert "`src/Calc.cs` (modify)" in body["body"]


def test_propose_without_matching_files_fails_cleanly(services, repo, capsys):
    assert action.main(["propose", "--instruction", "x", "--files", "nothing/*.py", "--base", "main"]) == 2
    assert "::error::No tracked files match" in capsys.readouterr().out


@pytest.mark.parametrize("path", ["../x.cs", "/etc/passwd", "C:/x.cs", "a/../../x", ".git/config", "src/.GIT/x", ".github/workflows/ci.yml"])
def test_proposed_paths_are_checked(tmp_path, path):
    with pytest.raises(action.ActionError):
        action.safe_path(tmp_path, path)


def test_workflow_changes_need_permission(tmp_path):
    assert action.safe_path(tmp_path, ".github/workflows/ci.yml", allow_workflows=True) == tmp_path / ".github" / "workflows" / "ci.yml"


def test_new_lines_of_a_diff():
    diff = "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n d\n"
    assert action.new_lines(diff) == {"f": {1, 2, 3, 4}}


# --- Files that cannot run here (they need a Linux with systemd): checked for consistency ---------
def unit(name: str) -> dict[str, list[str]]:
    """The settings of a service of systemd. A name can be there several times."""
    found: dict[str, list[str]] = {}
    for line in (DEPLOY / "systemd" / f"{name}.service").read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.startswith("#"):
            key, value = line.split("=", 1)
            found.setdefault(key, []).append(value)
    return found


def script(name: str) -> str:
    return (DEPLOY / "scripts" / name).read_text(encoding="utf-8")


SERVICES = ("patolink", "patolink-caddy", "patolink-teams", "patolink-runner")


def test_services_are_hardened_and_none_is_root():
    assert {path.stem for path in (DEPLOY / "systemd").iterdir()} == set(SERVICES)
    for name in SERVICES:
        service = unit(name)
        assert service.get("DynamicUser") == ["yes"] or service["User"][0] != "root"
        assert service["NoNewPrivileges"] == ["yes"] and service["ProtectSystem"] == ["strict"] and service["ProtectHome"] == ["yes"]
        assert service["CapabilityBoundingSet"] == (["CAP_NET_BIND_SERVICE"] if name == "patolink-caddy" else [""])
        assert service["Restart"] == ["always"] and service["WantedBy"] == ["multi-user.target"]
    users = [unit(name).get("User", ["dynamic"])[0] for name in SERVICES]
    assert len(set(users)) == len(users), "each one with its own user"


def test_the_api_only_listens_on_this_machine_but_knows_it_is_on_the_network():
    install = script("install.sh")
    assert 'echo "PATOLINK_HOST=127.0.0.1"' in install and 'echo "PATOLINK_BEHIND_PROXY=true"' in install
    assert unit("patolink")["EnvironmentFile"] == ["@DEPLOY@/config/patolink.env", "/etc/patolink/server.env"], "the last one wins"
    exposed = {"PATOLINK_HOST": "127.0.0.1", "PATOLINK_BEHIND_PROXY": "true"}
    for mode in ("palantir", "local"):
        with pytest.raises(ConfigError, match="company account"):
            Settings.from_env({**exposed, "PATOLINK_MODE": mode, "PATOLINK_API_TOKEN": TOKEN}).check_server()
    with pytest.raises(ConfigError, match="PATOLINK_API_TOKEN"):
        Settings.from_env(exposed).check_server()
    Settings.from_env({**exposed, "PATOLINK_API_TOKEN": TOKEN}).check_server()


def test_the_runner_cannot_see_the_credentials():
    runner = unit("patolink-runner")
    assert "EnvironmentFile" not in runner
    hidden = runner["InaccessiblePaths"][0].split()
    assert {"-@DEPLOY@/config", "-@DATA@", "-/etc/patolink", "-/var/lib/patolink-caddy", "-/var/backups"} <= set(hidden)
    written = re.search(r"runner_env=\$\(printf '([^']*)'", script("install.sh"))
    assert written and written[1] == r"PATOLINK_URL=%s\nPATOLINK_API_TOKEN=%s"
    assert "--token" not in script("install.sh"), "the arguments of a program can be seen by any user"


def test_teams_has_a_door_of_its_own_that_only_lets_its_messages_through():
    caddy = (DEPLOY / "config" / "Caddyfile.teams").read_text(encoding="utf-8")
    assert "https_port {$PATOLINK_TEAMS_PORT}" in caddy, "never the port of the PCs"
    assert template(".env.example")["PATOLINK_TEAMS_PORT"] == "8443"
    assert caddy.count("reverse_proxy") == 1 and "path /api/messages" in caddy and "respond 404" in caddy
    ignored = (DEPLOY / ".gitignore").read_text(encoding="utf-8")
    assert "config/teams.pem" in ignored


@pytest.mark.parametrize("name", ["Caddyfile", "Caddyfile.teams"])
def test_nobody_can_change_caddy_from_this_machine(name):
    caddy = (DEPLOY / "config" / name).read_text(encoding="utf-8")
    assert "admin off" in caddy, "the workflows of the runner reach 127.0.0.1"
    given = set(re.findall(r'echo "(PATOLINK_\w+)=', script("install.sh")))
    used = {variable for line in caddy.splitlines() if not line.startswith("#") for variable in re.findall(r"\{\$(\w+)\}", line)}
    assert used and used <= given


def template(name: str) -> dict[str, str]:
    lines = (DEPLOY / name).read_text(encoding="utf-8").splitlines()
    return dict(line.split("=", 1) for line in lines if "=" in line and not line.startswith("#"))


@pytest.mark.parametrize("changes, reason", [
    ({"PATOLINK_MODE": "palantir"}, None),
    ({"PATOLINK_MODE": "local"}, None),
    ({"PATOLINK_SIGNIN_ISSUER": ""}, "company account"),
])
def test_the_settings_template_only_needs_its_blanks_filled(changes, reason):
    values = template("config/patolink.env.example")
    for name in values:
        Settings.from_env({name: values[name]})  # each value is valid, and no retired name is used
    filled = {
        **values, "PATOLINK_HOST": "127.0.0.1", "PATOLINK_BEHIND_PROXY": "true",
        "PATOLINK_PALANTIR_URL": "https://company.palantirfoundry.com", "PATOLINK_PALANTIR_MODEL_STRONG": "ri.x",
        "PATOLINK_PALANTIR_CLIENT_ID": "id", "PATOLINK_PALANTIR_CLIENT_SECRET": "secret",
        "PATOLINK_LOCAL_MODEL_STRONG": "qwen", "PATOLINK_SIGNIN_ISSUER": "https://login.example.com",
        "PATOLINK_SIGNIN_CLIENT_ID": "app", "PATOLINK_SIGNIN_EMAIL_DOMAINS": "company.com", **changes,
    }
    assert set(filled) - {"PATOLINK_HOST", "PATOLINK_BEHIND_PROXY", "PATOLINK_MODE"} <= set(values), "every setting to fill in is in the template"
    settings = Settings.from_env(filled)
    if reason:
        with pytest.raises(ConfigError, match=reason):
            dataclasses.replace(settings, mode="palantir").check_server()
    else:
        settings.check_server()
        getattr(settings, settings.mode).check()


def test_secrets_stay_out_of_git():
    ignored = (DEPLOY / ".gitignore").read_text(encoding="utf-8").split()
    assert {".env", "config/patolink.env", "config/runner.env"} <= set(ignored)
    for example in ("config/patolink.env.example", "config/runner.env.example"):
        values = template(example)
        for key in ("PATOLINK_API_TOKEN", "PATOLINK_PALANTIR_TOKEN", "PATOLINK_PALANTIR_CLIENT_SECRET", "PATOLINK_LOCAL_API_KEY", "RUNNER_TOKEN"):
            assert values.get(key, "") == "", f"{example} must not ship a value for {key}"


@pytest.mark.parametrize("name", ["patolink-review.yml", "patolink-propose.yml"])
def test_workflows_run_on_the_server_and_never_interpolate_inputs(name):
    text = (DEPLOY / "github" / "workflows" / name).read_text(encoding="utf-8")
    workflow = yaml.safe_load(text)
    job = next(iter(workflow["jobs"].values()))
    assert job["runs-on"] == ["self-hosted", "patolink"]
    for step in job["steps"]:
        assert "${{" not in step.get("run", ""), "inputs must reach scripts through env, never inline"
    assert "secrets." not in text, "no GitHub secrets: the runner already has the API token"


def test_review_workflow_skips_forks():
    workflow = yaml.safe_load((DEPLOY / "github" / "workflows" / "patolink-review.yml").read_text(encoding="utf-8"))
    assert "head.repo.full_name == github.repository" in workflow["jobs"]["review"]["if"]

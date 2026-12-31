"""Command line: run the agents here, start the server, or send work to a server."""

from __future__ import annotations

import argparse
import asyncio
import base64
import dataclasses
import io
import json
import logging
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

from dotenv import load_dotenv

from patolink.config import ConfigError, Settings, adopt_old_names, parse_languages


class ApiError(RuntimeError):
    pass


def _request(url: str, path: str, body: dict | None = None, timeout: float = 60) -> bytes:
    headers = {"Content-Type": "application/json"}
    if token := os.environ.get("PATOLINK_API_TOKEN"):
        headers["Authorization"] = f"Bearer {token}"
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url.rstrip("/") + path, data=data, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.read()
    except urllib.error.HTTPError as exc:
        raise ApiError(f"HTTP {exc.code}: {exc.read().decode(errors='replace')}") from exc
    except urllib.error.URLError as exc:
        raise ApiError(f"Cannot reach {url}: {exc.reason}") from exc


def _prompt(args: argparse.Namespace) -> str:
    if args.file:
        return Path(args.file).read_text(encoding="utf-8-sig")
    if args.prompt:
        return args.prompt
    raise ConfigError("Give a prompt or --file.")


def _run_here(args: argparse.Namespace) -> int:
    from patolink.backends import create_client_factory
    from patolink.model_link import with_saved_model
    from patolink.workflow import run_job

    settings = with_saved_model(Settings.from_env())
    if args.languages is not None:
        settings = dataclasses.replace(settings, translate_to=parse_languages(args.languages))
    job_dir = Path(args.out) if args.out else settings.data_dir / "local" / uuid.uuid4().hex[:8]
    result = asyncio.run(run_job(_prompt(args), settings, create_client_factory(settings), job_dir, print))
    print(f"\n{(job_dir / 'report.txt').read_text(encoding='utf-8')}\nFiles in {job_dir.resolve()}")
    return 1 if result.status == "tests_failed" else 0


def _submit(args: argparse.Namespace) -> int:
    body: dict = {"prompt": _prompt(args)}
    if args.languages is not None:
        body["languages"] = list(parse_languages(args.languages))
    job_id = json.loads(_request(args.url, "/v1/jobs", body))["id"]
    print(f"Job {job_id} queued on {args.url}")
    if not args.wait:
        return 0

    seen = 0
    deadline = time.monotonic() + args.timeout
    while True:
        job = json.loads(_request(args.url, f"/v1/jobs/{job_id}"))
        for line in job["progress"][seen:]:
            print(line)
        seen = len(job["progress"])
        if job["status"] in ("done", "error"):
            break
        if time.monotonic() > deadline:
            raise ApiError(f"Still {job['status']} after {args.timeout}s. Later: patolink fetch {job_id}")
        time.sleep(args.poll)

    _download(args.url, job_id, Path(args.out or f"patolink-{job_id[:8]}"))
    if job["status"] == "error":
        print(f"The job failed: {job['error']}", file=sys.stderr)
        return 1
    print(json.dumps(job["result"], indent=2))
    return 1 if job["result"]["status"] == "tests_failed" else 0


def _download(url: str, job_id: str, out: Path) -> None:
    archive = zipfile.ZipFile(io.BytesIO(_request(url, f"/v1/jobs/{job_id}/artifacts.zip")))
    archive.extractall(out)  # zipfile strips absolute paths and ".." components
    print(f"Files in {out.resolve()}")


def _document(args: argparse.Namespace) -> int:
    body: dict = {"request": _prompt(args), "data": [
        {"name": Path(name).name, "content_base64": base64.b64encode(Path(name).read_bytes()).decode("ascii")} for name in args.data
    ]}
    if args.format:
        body["format"] = args.format
    made = json.loads(_request(args.url, "/v1/documents", body, args.timeout))
    if made["question"]:
        print(f"Before making it, the model asks: {made['question']}", file=sys.stderr)
        return 1
    # The server chose the name: only the last part of it, and never over another file.
    out = Path(args.out) if args.out else _free(Path(Path(made["name"]).name))
    out.write_bytes(base64.b64decode(made["content_base64"]))
    print(f"{out.resolve()} ({made['tokens']:,} tokens)")
    if made["check"]:
        print(f"Check these figures: the model wrote them and they are not in the data: {', '.join(made['check'])}")
    return 0


def _free(path: Path) -> Path:
    candidate, copy = path, 2
    while candidate.exists():
        candidate, copy = path.with_stem(f"{path.stem}-{copy}"), copy + 1
    return candidate


def _teams(args: argparse.Namespace) -> int:
    import datetime as dt

    from patolink.teams import package

    if args.what == "certificate":
        secret, public = package.make_certificate(Path(args.out or "."))
        print(f"{secret.resolve()}: for the server (PATOLINK_TEAMS_CERTIFICATE). It is a secret.\n{public.resolve()}: to upload to the application in Entra.")
        print(f"It is valid for {package.CERTIFICATE_DAYS} days: make another one before that.")
        return 0
    settings = Settings.from_env().teams
    settings.check_ids()
    if args.search:
        settings = replace(settings, search=True)
    if not (args.company and args.website and args.privacy and args.terms):
        raise ConfigError("Teams asks for --company, --website, --privacy and --terms.")
    today = dt.date.today()
    app = package.manifest(settings, name=args.name, company=args.company, website=args.website, privacy=args.privacy, terms=args.terms, version=args.app_version, today=today)
    print(f"{package.write_package(app, Path(args.out or 'patolink-teams.zip')).resolve()}: to upload to Teams.")
    if today < package.FILES_PERMISSION_FROM:
        print(f"Make it again from {package.FILES_PERMISSION_FROM}, with a higher --app-version: from 1 March 2027 it needs a permission to read files that Teams does not take yet.")
    return 0


def _usage(args: argparse.Namespace) -> int:
    from patolink.usage import UsageLog, as_csv, parse_range

    report = UsageLog(Settings.from_env().data_dir).report(*parse_range({"from": args.first, "to": args.last}))
    if args.csv:
        print(as_csv(report), end="")
        return 0
    print(f"{report['from']} to {report['to']}: {report['tokens']:,} tokens, {report['messages']:,} messages")
    for person in report["users"]:
        kinds = ", ".join(f"{k['kind']} {k['tokens']:,}" for k in person["kinds"])
        print(f"{person['user']:<40} {person['tokens']:>14,}  {kinds}")
    return 0


def _measure(args: argparse.Namespace) -> int:
    from patolink.backends import create_client_factory
    from patolink.measure import compare, measure, task_names
    from patolink.model_link import with_saved_model

    if args.list:
        print("\n".join(task_names()))
        return 0
    settings = with_saved_model(Settings.from_env())
    if args.compare:
        print(compare(settings))
        return 0
    outcomes = asyncio.run(measure(settings, create_client_factory(settings), args.tasks, max(1, args.repeat), args.model))
    return 0 if all(outcome.solved for outcome in outcomes) else 1


def _serve(args: argparse.Namespace) -> int:
    from patolink.server import serve

    serve(Settings.from_env())
    return 0


def _check(args: argparse.Namespace) -> int:
    from patolink.check import check

    return 0 if asyncio.run(check(Settings.from_env())) else 1


def _status(args: argparse.Namespace) -> int:
    print(_request(args.url, f"/v1/jobs/{args.job_id}").decode())
    return 0


def _fetch(args: argparse.Namespace) -> int:
    _download(args.url, args.job_id, Path(args.out or f"patolink-{args.job_id[:8]}"))
    return 0


# --- The arguments ----------------------------------------------------------------
def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="patolink", description="Prompt -> task, code, tests and docs.")
    parser.add_argument("--env-file", help="load settings from this file")
    commands = parser.add_subparsers(dest="command", required=True)
    work = argparse.ArgumentParser(add_help=False)
    work.add_argument("prompt", nargs="?")
    work.add_argument("--file", help="read the prompt from a text file")
    work.add_argument("--languages", help="translations, e.g. en,fr,de")
    work.add_argument("--out", help="output folder")
    remote = argparse.ArgumentParser(add_help=False)
    remote.add_argument("--url", help="server address (or PATOLINK_URL)")

    def add(name: str, action: Callable[[argparse.Namespace], int], what: str, *parents: argparse.ArgumentParser) -> argparse.ArgumentParser:
        command = commands.add_parser(name, parents=parents, help=what)
        command.set_defaults(action=action)
        return command

    add("run", _run_here, "run the agents on this machine", work)
    add("serve", _serve, "start the HTTP server")
    add("check", _check, "try the settings: the sign-in service and the models")
    _measure_arguments(add("measure", _measure, "how many sample tasks the agent solves with this model, in how long and with how many tokens"))
    _usage_arguments(add("usage", _usage, "what each person has used, from this server's data"))
    submit = add("submit", _submit, "send a task to the server", work, remote)
    submit.add_argument("--wait", action="store_true", help="wait and download the result")
    submit.add_argument("--timeout", type=int, default=7200)
    submit.add_argument("--poll", type=float, default=5)
    _document_arguments(add("document", _document, "ask the server for an Excel, Word, PDF or PowerPoint file", remote))
    _teams_arguments(add("teams", _teams, "prepare the bot of Microsoft Teams: its certificate or its app"))
    add("status", _status, "show a job", remote).add_argument("job_id")
    fetch = add("fetch", _fetch, "download the files of a job", remote)
    fetch.add_argument("job_id")
    fetch.add_argument("--out")
    return parser


def _measure_arguments(measure: argparse.ArgumentParser) -> None:
    measure.add_argument("tasks", nargs="*", help="only these tasks (all of them)")
    measure.add_argument("--repeat", type=int, default=1, help="times each task is done")
    measure.add_argument("--model", choices=("strong", "fast"), help="which of the two models of the server (strong)")
    measure.add_argument("--compare", action="store_true", help="the last result of each model, side by side")
    measure.add_argument("--list", action="store_true", help="the names of the tasks")


def _usage_arguments(usage: argparse.ArgumentParser) -> None:
    usage.add_argument("--from", dest="first", default="", help="first day, like 2026-01-31 (30 days ago)")
    usage.add_argument("--to", dest="last", default="", help="last day (today)")
    usage.add_argument("--csv", action="store_true", help="one line per person and kind of work, for a spreadsheet")


def _document_arguments(document: argparse.ArgumentParser) -> None:
    document.add_argument("prompt", nargs="?", help="what it has to say")
    document.add_argument("--file", help="read the request from a text file")
    document.add_argument("--data", action="append", default=[], help="a file with the data (.csv, .xlsx) or a text (.pdf, .docx, .txt, .md); it can be repeated")
    document.add_argument("--format", choices=("xlsx", "docx", "pdf", "pptx"), help="the kind of file (what the request says)")
    document.add_argument("--out", help="where to save it")
    document.add_argument("--timeout", type=int, default=900)


def _teams_arguments(teams: argparse.ArgumentParser) -> None:
    teams.add_argument("what", choices=("certificate", "package"))
    teams.add_argument("--out", help="the folder of the certificate, or the file of the app")
    teams.add_argument("--name", default="Patolink", help="the name people see in Teams")
    teams.add_argument("--app-version", default="1.0.0", help="higher each time the app changes")
    teams.add_argument("--company", help="who publishes the app")
    teams.add_argument("--website", help="https://...")
    teams.add_argument("--privacy", help="the address of the privacy statement")
    teams.add_argument("--terms", help="the address of the terms of use")
    teams.add_argument("--search", action="store_true", help="the bot searches SharePoint (PATOLINK_TEAMS_SEARCH)")


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    if args.env_file:
        if not Path(args.env_file).is_file():
            print(f"error: no such file: {args.env_file}", file=sys.stderr)
            return 2
        load_dotenv(args.env_file)
    if adopt_old_names(os.environ):
        print("Some settings still begin with DEVFACTORY_. They work, but rename them to PATOLINK_.", file=sys.stderr)
    if hasattr(args, "url"):
        args.url = args.url or os.environ.get("PATOLINK_URL") or "http://127.0.0.1:8080"
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("patolink").setLevel(logging.INFO if args.command == "serve" else logging.WARNING)

    try:
        return args.action(args)
    except (ConfigError, ApiError, OSError, RuntimeError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

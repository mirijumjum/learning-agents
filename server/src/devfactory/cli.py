"""Command line: run the agents here, start the server, or send work to a server."""

from __future__ import annotations

import argparse
import asyncio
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
from pathlib import Path

from dotenv import load_dotenv

from devfactory.config import ConfigError, Settings, parse_languages


class ApiError(RuntimeError):
    pass


def _request(url: str, path: str, body: dict | None = None) -> bytes:
    headers = {"Content-Type": "application/json"}
    if token := os.environ.get("DEVFACTORY_API_TOKEN"):
        headers["Authorization"] = f"Bearer {token}"
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url.rstrip("/") + path, data=data, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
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
    from devfactory.backends import create_client_factory
    from devfactory.model_link import with_saved_model
    from devfactory.workflow import run_job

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
            raise ApiError(f"Still {job['status']} after {args.timeout}s. Later: devfactory fetch {job_id}")
        time.sleep(args.poll)

    _download(args.url, job_id, Path(args.out or f"devfactory-{job_id[:8]}"))
    if job["status"] == "error":
        print(f"The job failed: {job['error']}", file=sys.stderr)
        return 1
    print(json.dumps(job["result"], indent=2))
    return 1 if job["result"]["status"] == "tests_failed" else 0


def _download(url: str, job_id: str, out: Path) -> None:
    archive = zipfile.ZipFile(io.BytesIO(_request(url, f"/v1/jobs/{job_id}/artifacts.zip")))
    archive.extractall(out)  # zipfile strips absolute paths and ".." components
    print(f"Files in {out.resolve()}")


def _usage(args: argparse.Namespace) -> int:
    from devfactory.usage import UsageLog, as_csv, parse_range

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
    from devfactory.backends import create_client_factory
    from devfactory.measure import compare, measure, task_names
    from devfactory.model_link import with_saved_model

    if args.list:
        print("\n".join(task_names()))
        return 0
    settings = with_saved_model(Settings.from_env())
    if args.compare:
        print(compare(settings))
        return 0
    outcomes = asyncio.run(measure(settings, create_client_factory(settings), args.tasks, max(1, args.repeat), args.model))
    return 0 if all(outcome.solved for outcome in outcomes) else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="devfactory", description="Prompt -> task, code, tests and docs.")
    parser.add_argument("--env-file", help="load settings from this file")
    commands = parser.add_subparsers(dest="command", required=True)

    work = argparse.ArgumentParser(add_help=False)
    work.add_argument("prompt", nargs="?")
    work.add_argument("--file", help="read the prompt from a text file")
    work.add_argument("--languages", help="translations, e.g. en,fr,de")
    work.add_argument("--out", help="output folder")
    remote = argparse.ArgumentParser(add_help=False)
    remote.add_argument("--url", help="server address (or DEVFACTORY_URL)")

    commands.add_parser("run", parents=[work], help="run the agents on this machine")
    commands.add_parser("serve", help="start the HTTP server")
    commands.add_parser("check", help="try the settings: the sign-in service and the models")
    measure = commands.add_parser("measure", help="how many sample tasks the agent solves with this model, in how long and with how many tokens")
    measure.add_argument("tasks", nargs="*", help="only these tasks (all of them)")
    measure.add_argument("--repeat", type=int, default=1, help="times each task is done")
    measure.add_argument("--model", choices=("strong", "fast"), help="which of the two models of the server (strong)")
    measure.add_argument("--compare", action="store_true", help="the last result of each model, side by side")
    measure.add_argument("--list", action="store_true", help="the names of the tasks")
    usage = commands.add_parser("usage", help="what each person has used, from this server's data")
    usage.add_argument("--from", dest="first", default="", help="first day, like 2026-01-31 (30 days ago)")
    usage.add_argument("--to", dest="last", default="", help="last day (today)")
    usage.add_argument("--csv", action="store_true", help="one line per person and kind of work, for a spreadsheet")
    submit = commands.add_parser("submit", parents=[work, remote], help="send a task to the server")
    submit.add_argument("--wait", action="store_true", help="wait and download the result")
    submit.add_argument("--timeout", type=int, default=7200)
    submit.add_argument("--poll", type=float, default=5)
    status = commands.add_parser("status", parents=[remote], help="show a job")
    status.add_argument("job_id")
    fetch = commands.add_parser("fetch", parents=[remote], help="download the files of a job")
    fetch.add_argument("job_id")
    fetch.add_argument("--out")

    args = parser.parse_args(argv)
    if args.env_file:
        if not Path(args.env_file).is_file():
            print(f"error: no such file: {args.env_file}", file=sys.stderr)
            return 2
        load_dotenv(args.env_file)
    if hasattr(args, "url"):
        args.url = args.url or os.environ.get("DEVFACTORY_URL") or "http://127.0.0.1:8080"
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("devfactory").setLevel(logging.INFO if args.command == "serve" else logging.WARNING)

    try:
        if args.command == "run":
            return _run_here(args)
        if args.command == "serve":
            from devfactory.server import serve

            serve(Settings.from_env())
            return 0
        if args.command == "check":
            from devfactory.check import check

            return 0 if asyncio.run(check(Settings.from_env())) else 1
        if args.command == "measure":
            return _measure(args)
        if args.command == "usage":
            return _usage(args)
        if args.command == "submit":
            return _submit(args)
        if args.command == "status":
            print(_request(args.url, f"/v1/jobs/{args.job_id}").decode())
            return 0
        _download(args.url, args.job_id, Path(args.out or f"devfactory-{args.job_id[:8]}"))
        return 0
    except (ConfigError, ApiError, OSError, RuntimeError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""devfactory-action: the bridge between a GitHub Actions job and the DevFactory API.

    devfactory-action health
    devfactory-action review  --base <sha> --head <sha> --pr <number>
    devfactory-action propose --instruction "..." --files "src/**/*.cs" --base main

Runs inside a checkout of the repository, on the self-hosted runner. Only the standard library, so
it works on any runner with Python 3.10+.

Environment:
    DEVFACTORY_URL, DEVFACTORY_API_TOKEN   the DevFactory API (the runner's .env sets both)
    GITHUB_TOKEN, GITHUB_REPOSITORY        set by the workflow
    GITHUB_API_URL, GITHUB_STEP_SUMMARY    set by GitHub Actions
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath

MARKER = "<!-- devfactory -->"
MAX_FILES = 60
MAX_FILE_BYTES = 400_000
MAX_CONTEXT_CHARS = 350_000
MAX_PARTS = 10  # requests for one review: a huge pull request must not take the whole day
MAX_BODY_CHARS = 60_000  # GitHub takes 65,536
KINDS = ("edit", "tests", "fix", "refactor", "document")
_HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")


class ActionError(RuntimeError):
    """A problem to report in the job log, without a traceback."""


# --- HTTP -------------------------------------------------------------------------------
def _call(url: str, token: str, body: dict | None = None, *, method: str | None = None, timeout: int = 900) -> dict:
    data = None if body is None else json.dumps(body).encode()
    verb = method or ("POST" if body is not None else "GET")
    request = urllib.request.Request(url, data=data, method=verb)
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")[:500]
        raise HttpError(exc.code, f"{verb} {url}: HTTP {exc.code} {detail}") from None
    except urllib.error.URLError as exc:
        raise ActionError(f"Cannot reach {url}: {exc.reason}") from None
    return json.loads(raw) if raw else {}


class HttpError(ActionError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def devfactory(path: str, body: dict | None = None) -> dict:
    base = os.environ.get("DEVFACTORY_URL", "http://devfactory:8080").rstrip("/")
    return _call(base + path, os.environ.get("DEVFACTORY_API_TOKEN", ""), body)


def github(path: str, body: dict | None = None, *, method: str | None = None) -> dict:
    token = os.environ.get("GITHUB_TOKEN", "")
    if not token:
        raise ActionError("GITHUB_TOKEN is not set: add 'GITHUB_TOKEN: ${{ github.token }}' to the step's env.")
    base = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    return _call(base + path, token, body, method=method, timeout=60)


def repository() -> str:
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
        raise ActionError("GITHUB_REPOSITORY is not set (owner/name).")
    return repo


# --- Git ----------------------------------------------------------------------------------
def git(*args: str, check: bool = True) -> str:
    result = subprocess.run(["git", "-c", "core.quotepath=off", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and result.returncode != 0:
        raise ActionError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def repo_root() -> Path:
    return Path(git("rev-parse", "--show-toplevel").strip())


def safe_path(root: Path, relative: str, *, allow_workflows: bool = False) -> Path:
    """A path the model proposed, refused unless it is a plain relative path inside the repository."""
    clean = relative.strip().replace("\\", "/")
    parts = PurePosixPath(clean).parts
    if (
        not clean
        or clean.startswith("/")
        or ":" in clean
        or any(p in ("", ".", "..") for p in parts)
        or any(p.lower() == ".git" for p in parts)
    ):
        raise ActionError(f"Refused path {relative!r}: not a relative path inside the repository.")
    if not allow_workflows and clean.lower().startswith(".github/"):
        raise ActionError(f"Refused path {relative!r}: changes under .github/ need --allow-workflows.")
    target = root.joinpath(*parts)
    resolved_root = root.resolve()
    current = target.parent
    while current != root and current != current.parent:
        if current.is_symlink():
            raise ActionError(f"Refused path {relative!r}: it goes through a link.")
        current = current.parent
    if target.is_symlink() or not str(target.resolve()).startswith(str(resolved_root)):
        raise ActionError(f"Refused path {relative!r}: outside the repository.")
    return target


def new_lines(diff: str) -> dict[str, set[int]]:
    """For each file, the line numbers of the new version that appear in the diff (where GitHub accepts comments)."""
    lines: dict[str, set[int]] = {}
    path, number = None, 0
    for line in diff.splitlines():
        if line.startswith("+++ "):
            target = line[4:].strip()
            path = target[2:] if target.startswith("b/") else None
            continue
        match = _HUNK.match(line)
        if match:
            number = int(match.group(1))
            continue
        if path is None or line.startswith(("--- ", "diff ", "index ")):
            continue
        if line.startswith("+") or line.startswith(" "):
            lines.setdefault(path, set()).add(number)
            number += 1
    return lines


def split_diff(diff: str, most: int) -> list[tuple[list[str], str]]:
    """The diff in parts of at most `most` characters, each with the files it has. A file goes whole if it fits; if not,
    its hunks are shared out. A hunk that does not fit by itself is cut: its first lines are reviewed."""
    pieces: list[tuple[str, str]] = []
    for file in re.split(r"^(?=diff --git )", diff, flags=re.MULTILINE):
        if not file.strip():
            continue
        head, *hunks = re.split(r"^(?=@@ )", file, flags=re.MULTILINE)
        path = _path_of(head)
        if len(file) <= most:
            pieces.append((path, file))
            continue
        together = head
        for hunk in hunks:
            if len(together) + len(hunk) > most and together != head:
                pieces.append((path, together))
                together = head
            if len(head) + len(hunk) > most:
                hunk = hunk[: max(0, most - len(head))].rsplit("\n", 1)[0] + "\n"
                print(f"::warning::A change of {path} is too long: only its first lines are reviewed.")
            together += hunk
        pieces.append((path, together[:most]))
    parts: list[tuple[list[str], str]] = []
    for path, piece in pieces:
        if parts and len(parts[-1][1]) + len(piece) <= most:
            paths, text = parts[-1]
            parts[-1] = (paths if path in paths else [*paths, path], text + piece)
        else:
            parts.append(([path], piece))
    return parts


def _path_of(head: str) -> str:
    """The file a piece of diff is about: its new name or, if it was deleted, the one it had."""
    for start in ("+++ b/", "rename to ", "--- a/"):
        if found := re.search(rf"^{re.escape(start)}(.+?)\t?$", head, re.MULTILINE):
            return found.group(1)
    return head.split("\n", 1)[0].rsplit(" b/", 1)[-1]


def _names(paths: list[str], most: int = 8) -> str:
    more = f" and {len(paths) - most} more" if len(paths) > most else ""
    return ", ".join(f"`{path}`" for path in paths[:most]) + more


def full_files(head: str, paths: list[str], budget: int) -> list[dict]:
    """The changed files whole, for context, while they fit."""
    files = []
    for path in paths:
        content = git("show", f"{head}:{path}", check=False)
        if content and "\0" not in content and len(content) <= budget and len(files) < MAX_FILES:
            files.append({"path": path, "content": content})
            budget -= len(content)
    return files


def write_summary(text: str) -> None:
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(text + "\n")


# --- Commands -----------------------------------------------------------------------------
def health(_: argparse.Namespace) -> int:
    print(json.dumps(devfactory("/healthz"), indent=2))
    print(json.dumps(devfactory("/v1/whoami"), indent=2))
    return 0


def review(args: argparse.Namespace) -> int:
    diff = git("diff", "--no-color", "--no-ext-diff", "--find-renames", f"{args.base}...{args.head}")
    if not diff.strip():
        print("No changes to review.")
        return 0
    parts = split_diff(diff, args.max_chars)
    changed = set(git("diff", "--name-only", "--diff-filter=AM", f"{args.base}...{args.head}").splitlines())
    request = f"Pull request #{args.pr}: {os.environ.get('PR_TITLE', '').strip()}".strip(": ")
    findings, summaries, missing = [], [], [path for paths, _ in parts[args.max_parts:] for path in paths]
    for number, (paths, part) in enumerate(parts[: args.max_parts], 1):
        about = f"{request}\n(Part {number} of {len(parts)}: the other files are reviewed apart.)" if len(parts) > 1 else request
        files = full_files(args.head, [path for path in paths if path in changed], args.max_chars - len(part))
        try:
            result = devfactory("/v1/assist/review", {"diff": part, "request": about, "files": files})
        except ActionError as exc:
            if len(parts) == 1:
                raise
            print(f"::warning::Part {number} of {len(parts)} could not be reviewed: {exc}")
            missing += paths
            continue
        findings += result.get("findings", [])
        summaries.append((paths, result.get("summary", "")))
    if not summaries:
        raise ActionError("No part of the pull request could be reviewed.")

    summary = summaries[0][1]
    if len(parts) > 1:
        summary = "\n\n".join(f"**{_names(paths)}**\n\n{text}" for paths, text in summaries)
    if missing := sorted(set(missing)):
        print(f"::warning::{len(missing)} file(s) not reviewed, or not whole.")
        summary += f"\n\n> [!WARNING]\n> Not reviewed, or not whole: {_names(missing)}"
    rows = [f"| {f['severity']} | `{f['path']}:{f['line']}` | {f['message']} |" for f in findings]
    table = ("\n| | Where | What |\n|---|---|---|\n" + "\n".join(rows)) if rows else ""
    body = f"{MARKER}\n### DevFactory review\n\n{summary}\n{table}\n\n<sub>Automatic review: check it before acting on it.</sub>"
    write_summary(body)
    if len(body) > MAX_BODY_CHARS:
        body = body[:MAX_BODY_CHARS].rsplit("\n", 1)[0] + "\n\n<sub>It goes on in the summary of the workflow.</sub>"

    if args.pr:
        commentable = new_lines(diff)
        comments = [
            {"path": f["path"], "line": f["line"], "side": "RIGHT", "body": f"**{f['severity']}**: {f['message']}"}
            for f in findings
            if f["line"] in commentable.get(f["path"], set())
        ]
        path = f"/repos/{repository()}/pulls/{args.pr}/reviews"
        review_body = {"commit_id": args.head, "event": "COMMENT", "body": body, "comments": comments}
        try:
            github(path, review_body)
        except HttpError as exc:
            if exc.status != 422 or not comments:
                raise
            github(path, {**review_body, "comments": []})  # a line GitHub does not accept: body only
        print(f"Review posted on PR #{args.pr}: {len(findings)} finding(s), {len(comments)} inline.")
    errors = sum(1 for f in findings if f["severity"] == "error")
    return 1 if args.fail_on_error and errors else 0


def select_files(root: Path, patterns: str) -> list[str]:
    wanted = [p for p in re.split(r"[\s,]+", patterns) if p]
    tracked = git("ls-files").splitlines()
    chosen = [path for path in tracked if any(fnmatch.fnmatch(path, pattern) for pattern in wanted)]
    files = [path for path in chosen if (root / path).is_file() and (root / path).stat().st_size <= MAX_FILE_BYTES]
    if not files:
        raise ActionError(f"No tracked files match {patterns!r}.")
    if len(files) > MAX_FILES:
        raise ActionError(f"{len(files)} files match; the limit is {MAX_FILES}. Narrow the patterns.")
    return files


def propose(args: argparse.Namespace) -> int:
    if args.kind not in KINDS:
        raise ActionError(f"--kind must be one of: {', '.join(KINDS)}")
    root = repo_root()
    paths = select_files(root, args.files)
    files, total = [], 0
    for path in paths:
        content = (root / path).read_text(encoding="utf-8", errors="replace")
        total += len(content)
        files.append({"path": path, "content": content})
    if total > MAX_CONTEXT_CHARS:
        raise ActionError(f"The files add up to {total} characters; the limit is {MAX_CONTEXT_CHARS}.")

    result = devfactory("/v1/assist/propose", {"instruction": args.instruction, "kind": args.kind, "files": files})
    changes = result.get("changes", [])
    summary = result.get("summary", "")
    if not changes:
        print(f"No changes proposed.\n{summary}")
        write_summary(f"### DevFactory\n\nNo changes proposed.\n\n{summary}")
        return 0

    # Validate every path before touching anything.
    targets = [(safe_path(root, c["path"], allow_workflows=args.allow_workflows), c) for c in changes]
    branch = f"{args.branch_prefix}{os.environ.get('GITHUB_RUN_ID') or os.getpid()}"
    git("switch", "--create", branch)
    for target, change in targets:
        if change["action"] == "delete":
            git("rm", "--quiet", "--", str(target.relative_to(root)))
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        original = target.read_bytes() if target.exists() else b""
        text = change["content"].replace("\r\n", "\n")
        if b"\r\n" in original:
            text = text.replace("\n", "\r\n")  # keep the file's line endings
        target.write_bytes(text.encode("utf-8"))
        git("add", "--", str(target.relative_to(root)))

    title = f"DevFactory: {args.instruction.strip().splitlines()[0][:72]}"
    git(
        "-c", f"user.name={args.author_name}", "-c", f"user.email={args.author_email}",
        "commit", "--quiet", "--message", title, "--message", summary or "(no summary)",
    )  # fmt: skip
    git("push", "--quiet", "origin", f"HEAD:refs/heads/{branch}")

    listing = "\n".join(f"- `{c['path']}` ({c['action']})" for c in changes)
    body = (
        f"{MARKER}\n**Instruction**\n\n> {args.instruction.strip()}\n\n**The agent's summary**\n\n{summary}\n\n"
        f"**Files**\n\n{listing}\n\n<sub>Automatic proposal by DevFactory: review it and test it before merging.</sub>"
    )
    pull = github(f"/repos/{repository()}/pulls", {"title": title, "head": branch, "base": args.base, "body": body, "draft": not args.ready})
    url = pull.get("html_url", "")
    print(f"Pull request: {url}")
    write_summary(f"### DevFactory\n\nPull request: {url}\n\n{listing}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="devfactory-action", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("health", help="check the API and the token")

    r = commands.add_parser("review", help="review a pull request's changes and comment on it")
    r.add_argument("--base", required=True, help="base commit")
    r.add_argument("--head", required=True, help="head commit")
    r.add_argument("--pr", type=int, default=0, help="pull request number (0 = only the job summary)")
    r.add_argument("--max-chars", type=int, default=MAX_CONTEXT_CHARS, help="characters of each request: a longer diff is reviewed in parts")
    r.add_argument("--max-parts", type=int, default=MAX_PARTS, help="the most parts; the files left out are named in the comment")
    r.add_argument("--fail-on-error", action="store_true", help="fail the job when there are 'error' findings")

    p = commands.add_parser("propose", help="ask for changes and open a pull request with them")
    p.add_argument("--instruction", required=True)
    p.add_argument("--kind", default="edit", help=", ".join(KINDS))
    p.add_argument("--files", required=True, help="tracked files to send, as patterns: 'src/*.cs tests/*.cs'")
    p.add_argument("--base", required=True, help="branch the pull request goes into")
    p.add_argument("--branch-prefix", default="devfactory/")
    p.add_argument("--ready", action="store_true", help="open it ready for review instead of as a draft")
    p.add_argument("--allow-workflows", action="store_true", help="allow changes under .github/")
    p.add_argument("--author-name", default="github-actions[bot]")
    p.add_argument("--author-email", default="41898282+github-actions[bot]@users.noreply.github.com")

    args = parser.parse_args(argv)
    try:
        return {"health": health, "review": review, "propose": propose}[args.command](args)
    except ActionError as exc:
        print(f"::error::{exc}")  # GitHub reads workflow commands from stdout
        return 2


if __name__ == "__main__":
    sys.exit(main())

"""Full tasks: their records on disk and the queue that runs them, one at a time."""

from __future__ import annotations

import asyncio
import dataclasses
import io
import json
import logging
import re
import shutil
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from devfactory.agents import ClientFactory, Meter
from devfactory.config import Settings
from devfactory.usage import UsageLog
from devfactory.workflow import run_job

log = logging.getLogger("devfactory")

MAX_QUEUED = 20
MAX_ERROR_CHARS = 2000
FINISHED = ("done", "error", "cancelled")
LISTED_FIELDS = ("id", "status", "created", "started", "finished", "user", "languages", "error")
LISTED_PROMPT_CHARS = 300
CLEAN_EVERY_SECONDS = 24 * 3600
_JOB_ID = re.compile(r"[0-9a-f]{32}")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class JobStore:
    """One folder per job; job.json is the record, so jobs survive a restart. What the lists show is kept in memory."""

    def __init__(self, data_dir: Path) -> None:
        self.root = data_dir / "jobs"
        self.root.mkdir(parents=True, exist_ok=True)
        jobs = [self.load(p.name) for p in self.root.iterdir() if p.is_dir()]
        self._listed = {job["id"]: _listed(job) for job in sorted((j for j in jobs if j), key=lambda j: j["created"])}

    def path(self, job_id: str) -> Path:
        return self.root / job_id

    def save(self, job: dict) -> None:
        folder = self.path(job["id"])
        folder.mkdir(parents=True, exist_ok=True)
        temporary = folder / "job.json.tmp"
        temporary.write_text(json.dumps(job, indent=2, ensure_ascii=False), encoding="utf-8")
        temporary.replace(folder / "job.json")
        self._listed[job["id"]] = _listed(job)

    def load(self, job_id: str) -> dict | None:
        if not _JOB_ID.fullmatch(job_id):
            return None
        record = self.path(job_id) / "job.json"
        return json.loads(record.read_text(encoding="utf-8")) if record.exists() else None

    def all(self) -> list[dict]:
        """Every job, oldest first, with what the lists show of it."""
        return list(self._listed.values())

    def delete_older(self, days: int) -> int:
        """Deletes the jobs that finished more than `days` ago, with their files. How many."""
        limit = datetime.now(timezone.utc) - timedelta(days=days)
        old = [j["id"] for j in self.all() if j["status"] in FINISHED and datetime.fromisoformat(j["finished"] or j["created"]) < limit]
        deleted = 0
        for job_id in old:
            try:
                shutil.rmtree(self.path(job_id))
            except OSError as exc:  # open in some program: the next time
                log.warning("job %s could not be deleted: %s", job_id, exc)
                continue
            del self._listed[job_id]
            deleted += 1
        return deleted


def _listed(job: dict) -> dict:
    return {**{field: job.get(field) for field in LISTED_FIELDS}, "prompt": job["prompt"][:LISTED_PROMPT_CHARS]}


class JobQueue:
    def __init__(self, settings: Settings, client_factory: ClientFactory, store: JobStore, usage: UsageLog | None = None) -> None:
        self._usage = usage
        self._settings = settings
        self._client_factory = client_factory
        self._store = store
        self._queue: asyncio.Queue[str] = asyncio.Queue()
        self._running: tuple[str, asyncio.Task] | None = None
        self._cancelling: set[str] = set()

    def use(self, settings: Settings, client_factory: ClientFactory) -> None:
        """Another model for the jobs that start from now on."""
        self._settings, self._client_factory = settings, client_factory

    def __len__(self) -> int:
        return self._queue.qsize()

    @property
    def is_full(self) -> bool:
        return len(self) >= MAX_QUEUED

    def add(self, prompt: str, languages: tuple[str, ...], user: str) -> dict:
        job = {
            "id": uuid.uuid4().hex,
            "status": "queued",
            "created": _now(),
            "user": user,
            "prompt": prompt,
            "languages": list(languages),
            "progress": [],
        }
        self._store.save(job)
        self._queue.put_nowait(job["id"])
        return job

    def cancel(self, job: dict) -> bool:
        """Stops a queued or running job. False if it is too late."""
        if job["status"] == "queued":
            self._finish(job, "cancelled")
        elif job["status"] == "running" and self._running and self._running[0] == job["id"]:
            self._cancelling.add(job["id"])
            self._running[1].cancel()
        else:
            return False
        return True

    def recover(self) -> None:
        """After a restart: queued jobs wait again; the one that was running is lost."""
        for listed in self._store.all():
            if listed["status"] in FINISHED or (job := self._store.load(listed["id"])) is None:
                continue
            if job["status"] == "queued":
                self._queue.put_nowait(job["id"])
            elif job["status"] == "running":
                self._finish(job, "error", error="The server restarted during this job.")

    async def work(self) -> None:
        """Runs the jobs one after another, for as long as the server lives."""
        while True:
            job_id = await self._queue.get()
            try:
                job = self._store.load(job_id)
                if job is not None and job["status"] == "queued":
                    await self._run_until_done_or_cancelled(job)
            except asyncio.CancelledError:
                raise
            except Exception:  # the worker must outlive any single job
                log.exception("job %s could not be processed", job_id)
            finally:
                self._running = None
                self._cancelling.discard(job_id)
                self._queue.task_done()

    async def clean(self) -> None:
        """Deletes old jobs now and then once a day, for as long as the server lives."""
        while self._settings.keep_jobs_days:
            try:
                if deleted := await asyncio.to_thread(self._store.delete_older, self._settings.keep_jobs_days):
                    log.info("%d jobs of more than %d days deleted", deleted, self._settings.keep_jobs_days)
            except Exception:  # it must not stop the server
                log.exception("the old jobs could not be deleted")
            await asyncio.sleep(CLEAN_EVERY_SECONDS)

    async def _run_until_done_or_cancelled(self, job: dict) -> None:
        task = asyncio.create_task(self._run(job))
        self._running = (job["id"], task)
        try:
            await task
        except asyncio.CancelledError:
            if job["id"] not in self._cancelling:
                raise  # the server is stopping
            self._finish(self._store.load(job["id"]) or job, "cancelled")

    async def _run(self, job: dict) -> None:
        job.update(status="running", started=_now())
        self._store.save(job)

        def progress(line: str) -> None:
            log.info("job %s %s", job["id"], line)
            job["progress"].append(f"{_now()} {line}")
            self._store.save(job)

        meter = Meter(self._settings.max_tokens_per_job)
        settings = dataclasses.replace(self._settings, translate_to=tuple(job["languages"]))
        try:
            result = await run_job(job["prompt"], settings, self._client_factory, self._store.path(job["id"]), progress, meter)
        except Exception as exc:
            log.exception("job %s failed", job["id"])
            self._finish(job, "error", error=f"{type(exc).__name__}: {exc}"[:MAX_ERROR_CHARS])
        else:
            self._finish(job, "done", result=dataclasses.asdict(result))
        finally:
            if self._usage:
                self._usage.add(job["user"], "job", meter.used)

    def _finish(self, job: dict, status: str, **extra: object) -> None:
        job.update(status=status, finished=_now(), **extra)
        self._store.save(job)


def zip_job(folder: Path) -> bytes:
    """The files of a finished job, without its record."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(folder.rglob("*")):
            if file.is_file() and file.name != "job.json" and "__pycache__" not in file.parts:
                archive.write(file, file.relative_to(folder).as_posix())
    return buffer.getvalue()

"""Running the generated tests. Generated code is untrusted code.

off     nothing is executed, only a syntax check (default)
docker  throw-away container: no network, read-only, no capabilities (use this on the server)
local   subprocess on this machine, for trusted experiments on your own laptop only
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path

from devfactory.config import Settings

PYTEST_INI = "[pytest]\npythonpath = .\naddopts = --import-mode=importlib\ntestpaths = tests\n"
_PYTEST_ARGS = ["-q", "--tb=short", "-p", "no:cacheprovider"]
_MAX_OUTPUT = 12_000
# Enough to start Python on Linux and Windows; API keys and tokens are NOT passed on.
_SAFE_ENV = ("PATH", "SYSTEMROOT", "TEMP", "TMP", "HOME", "LANG")


@dataclass(frozen=True)
class TestRun:
    executed: bool
    passed: bool
    output: str


async def run_tests(project: Path, settings: Settings) -> TestRun:
    if settings.sandbox == "off":
        return TestRun(executed=False, passed=True, output="Tests were NOT executed (DEVFACTORY_SANDBOX=off).")
    return await asyncio.to_thread(_run, project.resolve(), settings)


def _run(project: Path, settings: Settings) -> TestRun:
    env = {k: os.environ[k] for k in _SAFE_ENV if k in os.environ}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    container = ""
    if settings.sandbox == "docker":
        container = f"devfactory-{uuid.uuid4().hex[:12]}"
        command = [
            "docker", "run", "--rm", "--name", container,
            "--network", "none", "--read-only", "--tmpfs", "/tmp",
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--memory", "1g", "--cpus", "2", "--pids-limit", "256",
            "--user", "10001:10001",
            "-e", "PYTHONDONTWRITEBYTECODE=1", "-e", "PYTHONPATH=/work",
            "-v", f"{project}:/work:ro", "-w", "/work",
            settings.sandbox_image, "python", "-m", "pytest", *_PYTEST_ARGS,
        ]  # fmt: skip
    else:
        # PYTHONPATH lets the e2e tests find `app` in their subprocesses.
        env["PYTHONPATH"] = str(project)
        command = [sys.executable, "-m", "pytest", *_PYTEST_ARGS]

    try:
        result = subprocess.run(
            command,
            cwd=project,
            env=env,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=settings.sandbox_timeout_seconds,
        )
    except subprocess.TimeoutExpired:
        if container:  # killing the client does not stop the container
            subprocess.run(["docker", "kill", container], capture_output=True, env=env)
        return TestRun(True, False, f"Tests exceeded {settings.sandbox_timeout_seconds}s (possible infinite loop).")
    except FileNotFoundError:
        return TestRun(False, False, f"Cannot run tests: {command[0]!r} is not installed.")

    output = (result.stdout + result.stderr)[-_MAX_OUTPUT:]
    # Exit codes 125-127 come from docker itself (missing image, daemon down), not from the tests.
    if container and result.returncode >= 125:
        return TestRun(False, False, f"The sandbox could not start:\n{output}")
    return TestRun(True, result.returncode == 0, output)

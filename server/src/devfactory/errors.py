"""Turns what went wrong with a request into an HTTP status and a message a developer can act on."""

from __future__ import annotations

import logging
from collections.abc import Iterator

import httpx
import openai

from devfactory.agents import BudgetExceeded
from devfactory.assist import AssistError
from devfactory.config import ConfigError
from devfactory.files import FileProtocolError

log = logging.getLogger("devfactory")

MAX_CAUSES = 20
ASK_THE_ADMIN = "Tell whoever looks after the server."

try:
    import anthropic
except ImportError:  # an optional extra
    anthropic = None

SDKS = tuple(sdk for sdk in (openai, anthropic) if sdk)
TIMEOUTS = (httpx.TimeoutException, *(sdk.APITimeoutError for sdk in SDKS))
UNREACHABLE = (httpx.TransportError, *(sdk.APIConnectionError for sdk in SDKS))

# What the model service answers -> what the developer sees.
UPSTREAM = {
    401: (502, f"The model service rejected the server's credentials. {ASK_THE_ADMIN}"),
    403: (502, f"The model service does not let the server use this model. {ASK_THE_ADMIN}"),
    404: (502, f"The model service does not have the configured model. {ASK_THE_ADMIN}"),
    429: (429, "The model service's usage limit was reached: try again in a minute."),
}


def describe_failure(exc: BaseException) -> tuple[int, str]:
    """HTTP status and message for a failed request to the agents."""
    # The agent library wraps errors, so the one that matters may be inside.
    causes = list(_causes(exc))
    for cause in causes:
        if isinstance(cause, AssistError):
            return 400, str(cause)
        if isinstance(cause, FileProtocolError):
            return 502, f"The model's answer could not be used: {cause}"
        if isinstance(cause, BudgetExceeded):
            return 413, str(cause)
        if isinstance(cause, ConfigError):
            return 503, str(cause)
    for cause in causes:
        if (known := UPSTREAM.get(getattr(cause, "status_code", None))) is not None:
            return known
    if any(isinstance(cause, TIMEOUTS) for cause in causes):
        return 504, "The model took too long to answer."
    if any(isinstance(cause, UNREACHABLE) for cause in causes):
        return 502, f"The model service cannot be reached. {ASK_THE_ADMIN}"
    return 502, f"The model service failed ({type(exc).__name__})."


def _causes(exc: BaseException) -> Iterator[BaseException]:
    """The error and everything it was raised from, including errors kept as arguments."""
    pending, seen = [exc], set()
    while pending and len(seen) < MAX_CAUSES:
        current = pending.pop(0)
        if id(current) in seen:
            continue
        seen.add(id(current))
        yield current
        inner = [current.__cause__, current.__context__, *current.args]
        pending.extend(item for item in inner if isinstance(item, BaseException))

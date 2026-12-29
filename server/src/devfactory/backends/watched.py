"""A model with somebody watching: it measures each call and, if the model fails, asks the reserve one.

The reserve is another model of the same mode, never of another: what is meant to stay on the company's machines does.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass

from agent_framework import BaseChatClient, ChatResponse, ChatResponseUpdate, ResponseStream, SupportsChatGetResponse

from devfactory.errors import TIMEOUTS, UNREACHABLE, causes_of
from devfactory.metrics import Metrics

log = logging.getLogger("devfactory")

REST_SECONDS = 60  # after a failure the reserve goes first for a while, instead of failing every time
PASSING = (401, 403, 404, 408, 429)  # and 500 or more. Not 400: what is wrong is the request


@dataclass(frozen=True)
class NamedClient:
    model: str
    client: SupportsChatGetResponse


def is_the_models_fault(exc: BaseException) -> bool:
    """Whether another model could answer: this one is down, busy or missing."""
    for cause in causes_of(exc):
        status = getattr(cause, "status_code", None)
        if isinstance(status, int) and (status in PASSING or status >= 500):
            return "tool" not in str(cause).lower()  # it does not take tools: devfactory.tools goes on without them
        if isinstance(cause, (*TIMEOUTS, *UNREACHABLE)):
            return True
    return False


class WatchedClient(BaseChatClient):
    def __init__(self, usual: NamedClient, reserve: NamedClient | None, metrics: Metrics | None) -> None:
        super().__init__()
        self._usual = usual
        self._reserve = reserve
        self._metrics = metrics or Metrics()
        self._resting_until = 0.0

    def _in_order(self) -> list[NamedClient]:
        if self._reserve is None:
            return [self._usual]
        order = [self._usual, self._reserve]
        return order[::-1] if time.monotonic() < self._resting_until else order

    def _inner_get_response(self, *, messages, stream, options, **kwargs):  # type: ignore[override]
        updates = self._updates(messages, options) if stream else None
        return ResponseStream(updates, finalizer=ChatResponse.from_updates) if updates else self._whole(messages, options)

    async def _whole(self, messages, options) -> ChatResponse:
        order = self._in_order()
        for turn, named in enumerate(order):
            started = time.monotonic()
            try:
                response = await named.client.get_response(messages, stream=False, options=dict(options))
            except asyncio.CancelledError:
                self._ended(named, "cancelled", started)
                raise
            except Exception as exc:
                self._ended(named, "error", started)
                self._rest_or_raise(named, exc, last=turn == len(order) - 1)
            else:
                self._ended(named, "ok", started)
                return response
        raise AssertionError("unreachable")

    async def _updates(self, messages, options) -> AsyncIterator[ChatResponseUpdate]:
        order = self._in_order()
        for turn, named in enumerate(order):
            started, wrote, outcome = time.monotonic(), False, "cancelled"
            try:
                async for update in named.client.get_response(messages, stream=True, options=dict(options)):
                    wrote = True
                    yield update
                outcome = "ok"
                return
            except Exception as exc:
                outcome = "error"
                self._rest_or_raise(named, exc, last=wrote or turn == len(order) - 1)  # half an answer cannot be taken back
            finally:
                self._ended(named, outcome, started)

    def _rest_or_raise(self, named: NamedClient, exc: Exception, *, last: bool) -> None:
        fault = is_the_models_fault(exc)
        if fault and named is self._usual:
            self._resting_until = time.monotonic() + REST_SECONDS
        if last or not fault:
            raise exc
        log.warning("model %s failed (%s): trying the other one", named.model, type(exc).__name__)

    def _ended(self, named: NamedClient, outcome: str, started: float) -> None:
        self._metrics.count("devfactory_model_calls_total", model=named.model, outcome=outcome)
        if outcome == "ok":
            self._metrics.time("devfactory_model_seconds", time.monotonic() - started, model=named.model)
            if named is self._reserve:
                self._metrics.count("devfactory_model_reserve_total", model=self._usual.model)

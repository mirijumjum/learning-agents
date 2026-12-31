"""Whose turn it is: a few requests at a time, shared out among the people who ask.

Nobody can take every place: there is a most for each person. When a place is free it goes to whoever has fewest
requests running and, among them, to who has waited longest.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager


class Turns:
    def __init__(self, total: int, per_person: int) -> None:
        self._total = max(1, total)
        self._per_person = max(1, per_person)
        self._running: Counter[str] = Counter()
        self._queue: list[tuple[str, asyncio.Event]] = []

    @property
    def running(self) -> int:
        return self._running.total()

    @property
    def waiting(self) -> int:
        return len(self._queue)

    @asynccontextmanager
    async def turn(self, person: str, must_wait: Callable[[], Awaitable[None]] | None = None) -> AsyncIterator[None]:
        """Waits for a place and keeps it until the end. `must_wait` is called once, if there is none yet."""
        place = (person, asyncio.Event())
        self._queue.append(place)
        self._share_out()
        try:
            if not place[1].is_set() and must_wait is not None:
                await must_wait()
            await place[1].wait()
            yield
        finally:
            if place[1].is_set():
                self._running[person] -= 1
                self._running += Counter()  # forgets who has none left
            else:
                self._queue.remove(place)
            self._share_out()

    def _share_out(self) -> None:
        while self.running < self._total:
            ready = [place for place in self._queue if self._running[place[0]] < self._per_person]
            if not ready:
                return
            place = min(ready, key=lambda p: self._running[p[0]])  # min keeps the first of those that tie
            self._queue.remove(place)
            self._running[place[0]] += 1
            place[1].set()

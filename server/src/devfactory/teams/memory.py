"""What the bot remembers for a while, only in memory: nothing that is said or sent is written to disk."""

from __future__ import annotations

import asyncio
import secrets
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Generic, TypeVar

T = TypeVar("T")
MAX_BYTES = 200_000_000
MAX_ITEMS = 1_000


class Shelf(Generic[T]):
    """Things that go when nobody has used them for `seconds`, or when there is no room: the oldest first."""

    def __init__(self, seconds: float, size: Callable[[T], int], *, renew: bool, max_bytes: int = MAX_BYTES, clock: Callable[[], float] = time.monotonic) -> None:
        self._seconds, self._size, self._renew, self._max_bytes, self._clock = seconds, size, renew, max_bytes, clock
        self._items: OrderedDict[str, tuple[T, float]] = OrderedDict()

    def get(self, key: str) -> T | None:
        self.tidy()
        if key not in self._items:
            return None
        if self._renew:
            self.put(key, self._items[key][0])
        return self._items[key][0]

    def put(self, key: str, item: T) -> None:
        self._items.pop(key, None)
        self._items[key] = (item, self._clock() + self._seconds)

    def drop(self, key: str) -> None:
        self._items.pop(key, None)

    def tidy(self) -> None:
        for key in [key for key, (_, until) in self._items.items() if until <= self._clock()]:
            del self._items[key]
        used = sum(self._size(item) for item, _ in self._items.values())
        while len(self._items) > 1 and (used > self._max_bytes or len(self._items) > MAX_ITEMS):
            _, (item, _) = self._items.popitem(last=False)
            used -= self._size(item)


@dataclass
class Conversation:
    turns: list[tuple[str, str]] = field(default_factory=list)  # (who, what)
    data: dict[str, dict] = field(default_factory=dict)  # name -> as devfactory.documents.reading takes it
    document: str = ""  # what the model wrote for the latest document, to change it
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)  # one message at a time, in order

    def clear(self) -> None:
        self.turns, self.data, self.document = [], {}, ""

    @property
    def size(self) -> int:
        return sum(len(item["content_base64"]) for item in self.data.values()) + len(self.document) + sum(len(text) for _, text in self.turns)


@dataclass(frozen=True)
class ReadyFile:
    name: str
    media_type: str
    content: bytes


class Downloads:
    """The documents, each behind an address nobody can guess."""

    def __init__(self, minutes: int) -> None:
        self._shelf: Shelf[ReadyFile] = Shelf(minutes * 60, lambda file: len(file.content), renew=False)

    def add(self, file: ReadyFile) -> str:
        key = secrets.token_urlsafe(32)
        self._shelf.put(key, file)
        self._shelf.tidy()
        return key

    def get(self, key: str) -> ReadyFile | None:
        return self._shelf.get(key)

"""How many tokens each person uses, and on what kind of work.

One row per day, person and kind of work, in a small SQLite database. Never what was asked nor any code. Everybody
can see their own; managers (DEVFACTORY_MANAGERS), everybody's.
"""

from __future__ import annotations

import sqlite3
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

from devfactory.files import AssistError

DEFAULT_DAYS = 30
MAX_DAYS = 800

# What a request can say it is for, when its route does not tell: what is counted, and whether it is a message of its own.
ACTIVITIES = {"commit": ("commit", True), "pr": ("pr", True), "helper": ("agent", False)}


class UsageLog:
    def __init__(self, data_dir: Path) -> None:
        data_dir.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(data_dir / "usage.db", timeout=10)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS usage (day TEXT, user TEXT, kind TEXT, messages INTEGER, tokens INTEGER, "
            "PRIMARY KEY (day, user, kind))"
        )
        self._db.commit()

    def close(self) -> None:
        self._db.close()

    def add(self, user: str, kind: str, tokens: int, messages: int = 1, day: date | None = None) -> None:
        """Counts a request. The agent mode makes many for one message: only the first counts as a message."""
        with self._db:
            self._db.execute(
                "INSERT INTO usage VALUES (?, ?, ?, ?, ?) ON CONFLICT (day, user, kind) "
                "DO UPDATE SET messages = messages + excluded.messages, tokens = tokens + excluded.tokens",
                ((day or date.today()).isoformat(), user, kind, messages, tokens),
            )

    def report(self, first: date, last: date, user: str | None = None) -> dict:
        """What was used between two days, by one person or by everybody (then with a list of people)."""
        rows = self._db.execute(
            "SELECT day, user, kind, messages, tokens FROM usage WHERE day BETWEEN ? AND ? AND (? IS NULL OR user = ?)",
            (first.isoformat(), last.isoformat(), user, user),
        ).fetchall()
        report = {"from": first.isoformat(), "to": last.isoformat(), **_summary(rows)}
        if user is None:
            people: dict[str, list] = defaultdict(list)
            for row in rows:
                people[row[1]].append(row)
            users = [{"user": name, "last": max(r[0] for r in own), **_summary(own)} for name, own in people.items()]
            report["users"] = sorted(users, key=lambda u: -u["tokens"])
        return report


def _summary(rows: list[tuple]) -> dict:
    kinds: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    days: dict[str, int] = defaultdict(int)
    for day, _, kind, messages, tokens in rows:
        kinds[kind][0] += messages
        kinds[kind][1] += tokens
        days[day] += tokens
    return {
        "messages": sum(m for m, _ in kinds.values()),
        "tokens": sum(t for _, t in kinds.values()),
        "kinds": [{"kind": k, "messages": m, "tokens": t} for k, (m, t) in sorted(kinds.items(), key=lambda i: -i[1][1])],
        "days": [{"day": day, "tokens": tokens} for day, tokens in sorted(days.items())],
    }


def parse_range(query: dict[str, str]) -> tuple[date, date]:
    """?from=2026-01-01&to=2026-01-31, or the last 30 days."""
    try:
        last = date.fromisoformat(query["to"]) if query.get("to") else date.today()
        first = date.fromisoformat(query["from"]) if query.get("from") else last - timedelta(days=DEFAULT_DAYS - 1)
    except ValueError as exc:
        raise AssistError("'from' and 'to' must be dates like 2026-01-31.") from exc
    if not 0 <= (last - first).days <= MAX_DAYS:
        raise AssistError(f"'from' must come before 'to', by {MAX_DAYS} days at most.")
    return first, last


def as_csv(report: dict) -> str:
    """One line per person and kind of work, for a spreadsheet."""
    lines = ["user,kind,messages,tokens"]
    for person in report["users"]:
        # The name could start with a character that a spreadsheet takes for a formula.
        name = person["user"].replace('"', '""')
        name = f"'{name}" if name[:1] in "=+-@" else name
        lines += [f'"{name}",{k["kind"]},{k["messages"]},{k["tokens"]}' for k in person["kinds"]]
    return "\n".join(lines) + "\n"

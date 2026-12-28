"""How many tokens each person uses, and on what kind of work.

One row per day, person and kind of work, in a small SQLite database. Never what was asked nor any code. Everybody
can see their own; managers (DEVFACTORY_MANAGERS), everybody's. Managers can also limit what is used in a month: one
limit for everybody, and others for some people.

It also counts how the answers were rated, by day and kind of work, but not by whom: people say what they think.
"""

from __future__ import annotations

import sqlite3
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

from devfactory.files import AssistError

DEFAULT_DAYS = 30
MAX_DAYS = 800
MAX_LIMIT = 10**12
NEAR_LIMIT = 0.8  # of the limit of the month: worth telling the managers
EVERYBODY = "*"  # the limit of whoever has none of their own

# What a request can say it is for, when its route does not tell: what is counted, and whether it is a message of its own.
RATED = ("ask", "agent", "review", "commit", "pr", "edit", "tests", "fix", "refactor", "document")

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
        self._db.execute("CREATE TABLE IF NOT EXISTS limits (user TEXT PRIMARY KEY, tokens INTEGER)")
        self._db.execute("CREATE TABLE IF NOT EXISTS ratings (day TEXT, kind TEXT, good INTEGER, bad INTEGER, PRIMARY KEY (day, kind))")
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

    def rate(self, kind: str, good: bool | None, before: bool | None = None) -> None:
        """Counts what somebody thinks of an answer. `before` is what they said until now, if they change their mind."""
        def change(value: bool) -> int:
            return (good is value) - (before is value)

        with self._db:
            self._db.execute(
                "INSERT INTO ratings VALUES (?, ?, ?, ?) ON CONFLICT (day, kind) "
                "DO UPDATE SET good = good + excluded.good, bad = bad + excluded.bad",
                (date.today().isoformat(), kind, change(True), change(False)),
            )

    def ratings(self, first: date, last: date) -> list[dict]:
        """How the answers were rated between two days, the kinds with the most bad ones first."""
        rows = self._db.execute(
            "SELECT kind, SUM(good), SUM(bad) FROM ratings WHERE day BETWEEN ? AND ? GROUP BY kind",
            (first.isoformat(), last.isoformat()),
        ).fetchall()
        # Below zero: somebody took back, in these days, what they had said before them.
        counts = [{"kind": kind, "good": max(0, good), "bad": max(0, bad)} for kind, good, bad in rows]
        return sorted((c for c in counts if c["good"] or c["bad"]), key=lambda c: (-c["bad"], -c["good"]))

    def summary(self, last: date) -> dict:
        """The week that ends on `last` next to the one before, and who is about to run out of tokens this month."""
        def week(end: date) -> dict:
            report = self.report(end - timedelta(days=6), end)
            return {key: report[key] for key in ("from", "to", "messages", "tokens", "kinds")} | {"people": len(report["users"])}

        now, before = week(last), week(last - timedelta(days=7))
        ratings = self.ratings(last - timedelta(days=6), last)
        return now | {"before": {key: before[key] for key in ("messages", "tokens", "people")}, "ratings": ratings, "near": self.near_limit()}

    def near_limit(self) -> list[dict]:
        """Who has used most of their limit of this month, or all of it, first."""
        limits = self.limits()
        first = date.today().replace(day=1).isoformat()
        near = []
        for user, used in self._db.execute("SELECT user, SUM(tokens) FROM usage WHERE day >= ? GROUP BY user", (first,)):
            # A server token has no @: everybody's limit is not for it (see limit_of).
            limit = limits.get(user.lower(), limits.get(EVERYBODY, 0) if "@" in user else 0)
            if limit and used >= NEAR_LIMIT * limit:
                near.append({"user": user, "tokens": limit, "used": used})
        return sorted(near, key=lambda person: -person["used"] / person["tokens"])

    def month(self, user: str) -> int:
        """The tokens this person has used since the first of this month."""
        first = date.today().replace(day=1).isoformat()
        return self._db.execute("SELECT COALESCE(SUM(tokens), 0) FROM usage WHERE user = ? AND day >= ?", (user, first)).fetchone()[0]

    def limits(self) -> dict[str, int]:
        """The tokens a month of each person with a limit of their own (0: no limit), and of EVERYBODY else."""
        return dict(self._db.execute("SELECT user, tokens FROM limits ORDER BY user"))

    def set_limit(self, user: str, tokens: int | None) -> None:
        """None takes the limit away: that person then has everybody's."""
        with self._db:
            if tokens is None:
                self._db.execute("DELETE FROM limits WHERE user = ?", (user,))
            else:
                self._db.execute("INSERT OR REPLACE INTO limits VALUES (?, ?)", (user, tokens))

    def limit_of(self, user: str, *, is_service: bool = False) -> int | None:
        """Everybody's limit is for people: the automations of the server only have one if it is set for them."""
        limits = self.limits()
        return limits.get(user.lower(), 0 if is_service else limits.get(EVERYBODY, 0)) or None

    def allowance(self, user: str, *, is_service: bool = False) -> dict[str, int] | None:
        """The limit of this month and what is used of it. None: no limit."""
        limit = self.limit_of(user, is_service=is_service)
        return {"tokens": limit, "used": self.month(user)} if limit else None

    def left(self, user: str, *, is_service: bool = False) -> int | None:
        """What this person may still use this month. None: as much as they want."""
        allowance = self.allowance(user, is_service=is_service)
        return max(0, allowance["tokens"] - allowance["used"]) if allowance else None


def parse_limit(body: dict) -> tuple[str, int | None]:
    """{"user": "ana@company.com", "tokens": 1000000}: without a user, everybody's; tokens null takes it away."""
    user, tokens = body.get("user") or EVERYBODY, body.get("tokens")
    if not isinstance(user, str) or not 0 < len(user.strip()) <= 254:
        raise AssistError("'user' must be an e-mail address, or left out for everybody's limit.")
    if tokens is not None and (not isinstance(tokens, int) or isinstance(tokens, bool) or not 0 <= tokens <= MAX_LIMIT):
        raise AssistError("'tokens' must be a whole number, or null for no limit of their own.")
    return user.strip().lower(), tokens


def parse_rating(body: dict) -> tuple[str, bool | None, bool | None]:
    """{"kind": "ask", "good": true, "before": null}: good null takes back what was said before."""
    kind, good, before = body.get("kind"), body.get("good"), body.get("before")
    if kind not in RATED:
        raise AssistError(f"'kind' must be one of: {', '.join(RATED)}")
    if any(value not in (True, False, None) or isinstance(value, int) and not isinstance(value, bool) for value in (good, before)):
        raise AssistError("'good' and 'before' must be true, false or null.")
    return kind, good, before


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


def parse_week(query: dict[str, str]) -> date:
    """?to=2026-01-31: the last day of the week; today if it is left out."""
    try:
        return date.fromisoformat(query["to"]) if query.get("to") else date.today()
    except ValueError as exc:
        raise AssistError("'to' must be a date like 2026-01-31.") from exc


def as_csv(report: dict) -> str:
    """One line per person and kind of work, for a spreadsheet."""
    lines = ["user,kind,messages,tokens"]
    for person in report["users"]:
        # The name could start with a character that a spreadsheet takes for a formula.
        name = person["user"].replace('"', '""')
        name = f"'{name}" if name[:1] in "=+-@" else name
        lines += [f'"{name}",{k["kind"]},{k["messages"]},{k["tokens"]}' for k in person["kinds"]]
    return "\n".join(lines) + "\n"

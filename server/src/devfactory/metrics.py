"""How the server is doing, in the text format of Prometheus and for the page of the IDEs: how long it takes, what
fails and who waits.

Only numbers by kind of work and by model, since the server started. Never who asked, what they asked or any code.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Mapping
from datetime import datetime, timedelta, timezone

BUCKETS = (0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600)  # seconds
CONTENT_TYPE = "text/plain; version=0.0.4"
HOURS = 24  # of those that are remembered one by one

_HELP = {
    "devfactory_requests_total": "Requests of the assistant, by kind of work and how they ended.",
    "devfactory_request_seconds": "How long they took, with the wait for a turn.",
    "devfactory_wait_seconds": "How long they waited for a turn.",
    "devfactory_model_calls_total": "Calls to each model and how they ended.",
    "devfactory_model_seconds": "How long each model took to answer whole.",
    "devfactory_model_reserve_total": "Calls the reserve model took because the usual one failed.",
}

Labels = tuple[tuple[str, str], ...]


class Metrics:
    def __init__(self, clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> None:
        self._clock = clock
        self._since = clock()
        self._hours: dict[datetime, dict[str, int]] = {}
        self._counts: dict[str, dict[Labels, int]] = defaultdict(lambda: defaultdict(int))
        self._times: dict[str, dict[Labels, list[float]]] = defaultdict(dict)  # one count per bucket, then the sum

    def count(self, name: str, **labels: str) -> None:
        self._counts[name][tuple(labels.items())] += 1
        if name == "devfactory_requests_total" and labels["outcome"] != "cancelled":
            hour = self._this_hour()
            self._hours = {h: ended for h, ended in self._hours.items() if h > hour - timedelta(hours=HOURS)}
            self._hours.setdefault(hour, {"ok": 0, "failed": 0})["ok" if labels["outcome"] == "ok" else "failed"] += 1

    def _this_hour(self) -> datetime:
        return self._clock().replace(minute=0, second=0, microsecond=0)

    def time(self, name: str, seconds: float, **labels: str) -> None:
        times = self._times[name].setdefault(tuple(labels.items()), [0.0] * (len(BUCKETS) + 2))
        times[next((i for i, most in enumerate(BUCKETS) if seconds <= most), len(BUCKETS))] += 1
        times[-1] += seconds

    def summary(self) -> dict:
        """The same for people: averages by kind of work and by model, the most used first, and the last hours."""
        this_hour = self._this_hour()
        hours = [this_hour - timedelta(hours=ago) for ago in reversed(range(HOURS))]
        kinds, models = self._ended("devfactory_requests_total", "kind"), self._ended("devfactory_model_calls_total", "model")
        reserve = {dict(labels)["model"]: count for labels, count in self._counts["devfactory_model_reserve_total"].items()}
        return {
            "since": self._since.isoformat(),
            "kinds": [
                {"kind": kind, **ended, "seconds": self._average("devfactory_request_seconds", kind=kind), "waited": self._average("devfactory_wait_seconds", kind=kind)}
                for kind, ended in kinds
            ],
            "models": [{"model": model, **ended, "seconds": self._average("devfactory_model_seconds", model=model), "reserve": reserve.get(model, 0)} for model, ended in models],
            "hours": [{"hour": hour.isoformat(), **self._hours.get(hour, {"ok": 0, "failed": 0})} for hour in hours],
        }

    def _ended(self, name: str, label: str) -> list[tuple[str, dict[str, int]]]:
        found: dict[str, dict[str, int]] = {}
        for labels, count in self._counts[name].items():
            values = dict(labels)
            if values["outcome"] != "cancelled":
                ended = found.setdefault(values[label], {"ok": 0, "failed": 0})
                ended["ok" if values["outcome"] == "ok" else "failed"] += count
        return sorted(found.items(), key=lambda item: -sum(item[1].values()))

    def _average(self, name: str, **labels: str) -> float:
        times = self._times[name].get(tuple(labels.items()))
        return round(times[-1] / sum(times[:-1]), 2) if times else 0.0

    def text(self, now: Mapping[str, int]) -> str:
        """Everything, with the values of this moment that are kept elsewhere."""
        lines: list[str] = []
        for name, counts in self._counts.items():
            if not counts:
                continue
            lines += [f"# HELP {name} {_HELP[name]}", f"# TYPE {name} counter"]
            lines += [f"{name}{_labels(labels)} {value}" for labels, value in counts.items()]
        for name, all_times in self._times.items():
            if not all_times:
                continue
            lines += [f"# HELP {name} {_HELP[name]}", f"# TYPE {name} histogram"]
            for labels, times in all_times.items():
                total = 0
                for most, value in zip((*map(str, BUCKETS), "+Inf"), times):
                    total += int(value)
                    lines.append(f"{name}_bucket{_labels((*labels, ('le', most)))} {total}")
                lines += [f"{name}_sum{_labels(labels)} {times[-1]:.3f}", f"{name}_count{_labels(labels)} {total}"]
        for name, value in now.items():
            lines += [f"# TYPE {name} gauge", f"{name} {value}"]
        return "\n".join(lines) + "\n"


def _labels(labels: Labels) -> str:
    def plain(text: str) -> str:
        return text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")

    return "{" + ",".join(f'{name}="{plain(value)}"' for name, value in labels) + "}" if labels else ""

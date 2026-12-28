"""The report as text."""

from report.filters import visible
from report.store import people_of


def report(team: str, hidden: tuple[str, ...] = ()) -> str:
    people = visible(people_of(team), hidden)
    return f"{team}: {', '.join(sorted(people)) or 'nobody'}"

"""The people of each team."""

TEAMS = {
    "red": ["Ana", "Luis"],
    "blue": ["Marta"],
    "green": [],
}


def people_of(team: str) -> list[str]:
    return TEAMS.get(team, [])

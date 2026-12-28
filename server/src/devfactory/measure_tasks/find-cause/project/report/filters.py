"""Who appears in a report."""


def visible(people: list[str], hidden: tuple[str, ...] = (), found: list[str] = []) -> list[str]:
    for person in people:
        if person not in hidden:
            found.append(person)
    return found

"""Reading, one by one, the fields of the JSON that the model writes."""

from __future__ import annotations

from devfactory.documents.data import clean_text
from devfactory.files import FileProtocolError

MAX_PARAGRAPH = 1_500


def as_object(value: object, name: str) -> dict:
    if not isinstance(value, dict):
        raise FileProtocolError(f"every {name} must be an object.")
    return value


def text_of(raw: dict, name: str) -> str:
    value = raw.get(name)
    if value is None:
        return ""
    if not isinstance(value, (str, int, float)):
        raise FileProtocolError(f"'{name}' must be text.")
    return clean_text(str(value)).strip()


def texts_of(raw: dict, name: str) -> list[str]:
    value = raw.get(name) or []
    if isinstance(value, str):
        value = value.split("\n")
    if not isinstance(value, list) or not all(isinstance(item, (str, int, float)) for item in value):
        raise FileProtocolError(f"'{name}' must be a list of texts.")
    texts = [text for item in value if (text := " ".join(clean_text(str(item)).split()))]
    if any(len(text) > MAX_PARAGRAPH for text in texts):
        raise FileProtocolError(f"a text of '{name}' is longer than {MAX_PARAGRAPH} characters: divide it.")
    return texts


def find_column(columns: list[str], name: object) -> int:
    wanted = str(name).strip().lower()
    for index, column in enumerate(columns):
        if column.lower() == wanted:
            return index
    raise FileProtocolError(f"there is no column {name!r}. The columns are: {', '.join(columns)}.")


def names_of(raw: dict, name: str) -> list:
    value = raw.get(name)
    if value is None or value is False:
        return []
    value = value if isinstance(value, list) else [value]
    if not all(isinstance(item, (str, int, float)) for item in value):
        raise FileProtocolError(f"'{name}' must be a list of columns.")
    return value

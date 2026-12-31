"""The files of a request, whatever they are: tables, whose figures the program works out, and texts."""

from __future__ import annotations

import base64
import binascii
from dataclasses import dataclass, field

from devfactory.documents.data import MAX_ROWS, Table, clean_text, decoded, read_csv, read_excel
from devfactory.documents.text import Text, plain, read_pdf, read_word
from devfactory.files import AssistError

MAX_FILES = 5
KINDS = ".csv, .tsv, .xlsx, .pdf, .docx, .txt or .md"
CHECKED_LINES = 20


@dataclass
class Files:
    tables: list[Table] = field(default_factory=list)
    texts: list[Text] = field(default_factory=list)

    def add(self, item: Table | Text) -> None:
        (self.tables if isinstance(item, Table) else self.texts).append(item)

    @property
    def names(self) -> list[str]:
        return [item.name for item in (*self.tables, *self.texts)]


def parse_files(body: dict) -> Files:
    """[{"name": "a.csv", "content": "..."}, {"name": "b.pdf", "content_base64": "..."}]."""
    items = body.get("data", [])
    if not isinstance(items, list) or len(items) > MAX_FILES:
        raise AssistError(f"'data' must be a list of at most {MAX_FILES} files.")
    files = Files()
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not item["name"].strip():
            raise AssistError("Every file of 'data' must have a 'name'.")
        name = " ".join(clean_text(item["name"]).split()).replace('"', "'")[:200]
        text, encoded = item.get("content"), item.get("content_base64")
        if isinstance(text, str):
            files.add(_read_text(name, text))
        elif isinstance(encoded, str):
            for part in read_file(name, _decode(name, encoded)):
                files.add(part)
        else:
            raise AssistError(f"{name!r} needs its 'content' (text) or 'content_base64'.")
    names = [name.lower() for name in files.names]
    if len(set(names)) != len(names):
        raise AssistError("Two files of 'data' have the same name.")
    if sum(len(table.rows) for table in files.tables) > MAX_ROWS:
        raise AssistError(f"The data has more than {MAX_ROWS} rows.")
    return files


def _ending(name: str) -> str:
    return name.lower().rsplit(".", 1)[-1]


def _decode(name: str, encoded: str) -> bytes:
    try:
        return base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise AssistError(f"{name!r} is not valid base64.") from exc


def read_file(name: str, data: bytes) -> list[Table] | list[Text]:
    ending = _ending(name)
    if ending in ("xlsx", "xlsm"):
        return read_excel(name, data)
    if ending == "pdf":
        return [read_pdf(name, data)]
    if ending in ("docx", "docm"):
        return [read_word(name, data)]
    if ending in ("csv", "tsv", "txt", "md"):
        return [_read_text(name, decoded(name, data))]
    if ending == "doc":
        raise AssistError(f"{name!r} is of an old Word: save it as .docx and send it again.")
    raise AssistError(f"{name!r} cannot be read: send {KINDS} files.")


def _read_text(name: str, content: str) -> Table | Text:
    ending = _ending(name)
    return plain(name, content) if ending == "md" or (ending == "txt" and not has_columns(content)) else read_csv(name, content)


def has_columns(content: str) -> bool:
    """Whether a text is a table: the same separator, as many times in every line."""
    lines = [line for line in content.splitlines() if line.strip()][:CHECKED_LINES]
    return len(lines) > 1 and any(lines[0].count(mark) and len({line.count(mark) for line in lines}) == 1 for mark in ";\t|,")

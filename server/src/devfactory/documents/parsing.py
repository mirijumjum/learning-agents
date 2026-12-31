"""Reading a document as the model writes it, in JSON, and checking it."""

from __future__ import annotations

import json

from devfactory.documents.content import FORMATS, Chart, Document, Question, Section
from devfactory.documents.data import Table, kind_of
from devfactory.documents.fields import find_column, names_of, as_object, text_of, texts_of
from devfactory.documents.tables import read_table, read_totals
from devfactory.files import FileProtocolError, clean_answer

CHARTS = ("bar", "line", "pie")
MAX_SECTIONS = 40
MAX_SERIES = 4
MAX_BARS = 30
MAX_POINTS = 400
MAX_SLICES = 6
# What fits across a page. A spreadsheet has no such limit.
MAX_COLUMNS = {"pdf": 12, "pptx": 8, "docx": 12}


def parse_document(answer: str, wanted: str | None, tables: list[Table]) -> Document:
    answer = clean_answer(answer)
    start, end = answer.find("{"), answer.rfind("}")
    if start < 0 or end < start:
        raise FileProtocolError("it is not a JSON object.")
    try:
        raw = json.loads(answer[start : end + 1], strict=False, parse_constant=_no_constant)
    except ValueError as exc:
        raise FileProtocolError(f"it is not valid JSON ({exc}). It may be cut off: write a shorter document.") from exc
    if question := text_of(raw, "question"):
        raise Question(question)
    kind = wanted or raw.get("format")
    if kind not in FORMATS:
        raise FileProtocolError(f"'format' must be one of: {', '.join(FORMATS)}.")
    sections = raw.get("sections")
    if not isinstance(sections, list) or not 0 < len(sections) <= MAX_SECTIONS:
        raise FileProtocolError(f"'sections' must be a list of 1 to {MAX_SECTIONS} sections.")
    title = text_of(raw, "title")
    if not title:
        raise FileProtocolError("'title' is missing.")
    return Document(
        kind, title[:200], text_of(raw, "subtitle")[:300], text_of(raw, "language").lower()[:2],
        [_section(as_object(item, "section"), number, kind, tables) for number, item in enumerate(sections, 1)],
    )  # fmt: skip


def _no_constant(name: str) -> None:
    raise ValueError(f"{name} is not a number")


def _section(raw: dict, number: int, kind: str, tables: list[Table]) -> Section:
    try:
        section = Section(text_of(raw, "heading")[:200] or str(number), texts_of(raw, "text"), texts_of(raw, "bullets"))
        if raw.get("table") is not None:
            wanted = as_object(raw["table"], "table")
            section.table, addable = read_table(wanted, tables)
            section.totals = read_totals(wanted, section.table, addable)
            if len(section.table.columns) > MAX_COLUMNS.get(kind, 1_000):
                raise FileProtocolError(f"its table has {len(section.table.columns)} columns and only {MAX_COLUMNS[kind]} fit: choose them with 'columns'.")
        if raw.get("chart") is not None:
            if section.table is None:
                raise FileProtocolError("a chart shows the table of its section, and there is none.")
            section.chart = _chart(as_object(raw["chart"], "chart"), section.table)
        if not (section.text or section.bullets or section.table):
            raise FileProtocolError("it is empty.")
        return section
    except FileProtocolError as exc:
        raise FileProtocolError(f"in section {number}, {exc}") from exc


def _chart(raw: dict, table: Table) -> Chart:
    kind = raw.get("type", "bar")
    if kind not in CHARTS:
        raise FileProtocolError(f"the 'type' of a chart must be one of: {', '.join(CHARTS)}.")
    label, chosen = find_column(table.columns, raw.get("labels")), [find_column(table.columns, name) for name in names_of(raw, "values")]
    if not 0 < len(chosen) <= MAX_SERIES or (kind == "pie" and len(chosen) != 1):
        raise FileProtocolError(f"a chart has 1 to {MAX_SERIES} 'values', and a pie only one.")
    for index in chosen:
        if kind_of(table.column(index)) != "number":
            raise FileProtocolError(f"{table.columns[index]!r} is not a column of numbers: it cannot be in a chart.")
    most = {"bar": MAX_BARS, "line": MAX_POINTS, "pie": MAX_SLICES}[kind]
    if len(table.rows) > most:
        raise FileProtocolError(f"a {kind} chart takes at most {most} rows and the table has {len(table.rows)}: use 'group_by' or 'limit', or another type.")
    if kind == "pie" and any(value is None or value < 0 for value in table.column(chosen[0])):
        raise FileProtocolError("a pie cannot have negative or empty values: use bars.")
    labels = ["" if cell is None else str(cell) for cell in table.column(label)]
    return Chart(kind, labels, [(table.columns[i], table.column(i)) for i in chosen], label, chosen)

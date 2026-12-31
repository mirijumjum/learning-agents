"""The tables that come with a request: CSV or Excel files, read here and never by the model.

The model only sees what a table looks like. The figures of a document are taken from the table itself, so they are
the right ones however many rows there are.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import re
import zipfile
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from openpyxl import load_workbook

from devfactory.files import AssistError

MAX_ROWS = 50_000
MAX_COLUMNS = 100
MAX_UNZIPPED = 100_000_000  # an Excel file is a zip: a small one can be huge inside
SHOWN_WHOLE = 40  # a table of up to so many rows is shown whole to the model
SAMPLE = 5
SHOWN_CELL = 80

Cell = str | int | float | bool | dt.date | None

_NOT_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_POINT = re.compile(r"[+-]?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?")  # 1,234.5
_COMMA = re.compile(r"[+-]?(\d+|\d{1,3}(\.\d{3})+)(,\d+)?")  # 1.234,5
_CODE = re.compile(r"[+-]?0\d")  # 08001 is a code: as a number it would lose its zero
_ISO = re.compile(r"(\d{4})-(\d{2})-(\d{2})")
_DAY = re.compile(r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})")
MAX_DIGITS = 15  # what a spreadsheet keeps of a number


@dataclass
class Table:
    name: str
    columns: list[str]
    rows: list[list[Cell]]

    def column(self, index: int) -> list[Cell]:
        return [row[index] for row in self.rows]


def clean_text(text: str) -> str:
    """Without the characters that no document can have inside."""
    return _NOT_XML.sub("", text)


def is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def kind_of(values: Iterable[Cell]) -> str:
    """"number", "date" or "text": what all the values that are there have in common."""
    there = [v for v in values if v is not None]
    if there and all(is_number(v) for v in there):
        return "number"
    return "date" if there and all(isinstance(v, dt.date) for v in there) else "text"


# --- Reading ------------------------------------------------------------------
def decoded(name: str, data: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252"):  # Excel still saves its CSV files in the second one
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise AssistError(f"{name!r} is not a text file.")


def read_csv(name: str, text: str) -> Table:
    text = clean_text(text.lstrip("\ufeff"))
    first = next((line for line in text.splitlines() if line.strip()), "")
    delimiter = max(";\t|,", key=first.count)  # the order decides a tie
    try:
        lines = list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter))
    except csv.Error as exc:
        raise AssistError(f"{name!r} cannot be read as CSV: {exc}") from exc
    table = _table(name, [[cell.strip() or None for cell in line] for line in lines])
    # Where the decimals have a comma, the columns are separated by semicolons.
    columns = [typed(table.column(i), european=delimiter == ";") for i in range(len(table.columns))]
    table.rows = [list(row) for row in zip(*columns, strict=True)]
    return table


def read_excel(name: str, data: bytes) -> list[Table]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if sum(entry.file_size for entry in archive.infolist()) > MAX_UNZIPPED:
                raise AssistError(f"{name!r} is too large.")
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        sheets = []
        for sheet in book.worksheets:
            lines: list[list[Cell]] = []
            for row in sheet.iter_rows(max_col=MAX_COLUMNS + 1, values_only=True):
                lines.append([_excel_cell(value) for value in row])
                if len(lines) > MAX_ROWS + 100:
                    raise AssistError(f"{name!r} has more than {MAX_ROWS} rows.")
            if any(value is not None for line in lines for value in line):
                sheets.append((sheet.title, lines))
        book.close()
    except AssistError:
        raise
    except Exception as exc:  # openpyxl raises almost anything with a damaged file
        raise AssistError(f"{name!r} cannot be read as an Excel file.") from exc
    if not sheets:
        raise AssistError(f"{name!r} has no data.")
    return [_table(name if len(sheets) == 1 else f"{name} / {title}", lines) for title, lines in sheets]


def _excel_cell(value: object) -> Cell:
    if isinstance(value, dt.datetime):
        return value.date() if value.time() == dt.time() else value.replace(tzinfo=None)
    if value is None or isinstance(value, (bool, int, float, dt.date)):
        return value
    text = clean_text(str(value)).strip()
    return None if not text or text in ("#N/A", "#REF!", "#VALUE!", "#DIV/0!", "#NAME?", "#NUM!", "#NULL!") else text


def _table(name: str, lines: Sequence[Sequence[Cell]]) -> Table:
    """The heading is the first line that is about as wide as the data: files often start with a title."""
    lines = [line for line in lines if any(cell is not None for cell in line)]
    widths = [sum(cell is not None for cell in line) for line in lines[:20]]
    if len(lines) < 2:
        raise AssistError(f"{name!r} needs a first line with the names of the columns, and data below.")
    start = next(i for i, width in enumerate(widths) if width >= 0.6 * max(widths))
    lines = lines[start:]
    if len(lines) < 2:
        raise AssistError(f"{name!r} has no data below the names of the columns.")
    size = max(max((i + 1 for i, cell in enumerate(line) if cell is not None), default=0) for line in lines)
    if size > MAX_COLUMNS:
        raise AssistError(f"{name!r} has more than {MAX_COLUMNS} columns.")
    rows = [[*line[:size], *[None] * (size - len(line))] for line in lines]
    return Table(name, unique_names(rows[0]), rows[1:])


def unique_names(cells: Sequence[Cell]) -> list[str]:
    names: list[str] = []
    for number, cell in enumerate(cells, 1):
        base = name = " ".join(str(cell).split()) if cell is not None else f"Column {number}"
        copy = 2
        while name.lower() in (n.lower() for n in names):
            name, copy = f"{base} ({copy})", copy + 1
        names.append(name)
    return names


# --- Text that is a number or a date --------------------------------------------
def typed(values: list[Cell], *, european: bool = False) -> list[Cell]:
    """A column as numbers or dates, only if everything in it is one. "1.234" depends on where it was written."""
    texts = [v for v in values if v is not None]
    if not texts or not all(isinstance(v, str) for v in texts):
        return values
    for read in (_numbers, _dates):
        if (found := read(texts, european)) is not None:
            there = iter(found)
            return [None if v is None else next(there) for v in values]
    return values


def _numbers(texts: list[str], european: bool) -> list[Cell] | None:
    if any(_CODE.match(t) or sum(c.isdigit() for c in t) > MAX_DIGITS for t in texts):
        return None
    point, comma = (all(style.fullmatch(t) for t in texts) for style in (_POINT, _COMMA))
    if not point and not comma:
        return None
    if comma and (european or not point):
        texts = [t.replace(".", "").replace(",", ".") for t in texts]
    else:
        texts = [t.replace(",", "") for t in texts]
    return [float(t) if "." in t else int(t) for t in texts]


def _dates(texts: list[str], european: bool) -> list[Cell] | None:
    try:
        if all(_ISO.fullmatch(t) for t in texts):
            return [dt.date.fromisoformat(t) for t in texts]
        found = [_DAY.fullmatch(t) for t in texts]
        if not all(found):
            return None
        parts = [tuple(map(int, match.groups())) for match in found]
        day_first = any(a > 12 for a, _, _ in parts)
        if not day_first and not european and not any(b > 12 for _, b, _ in parts):
            return None  # 03/04/2026 may be two days: better as it was written
        day_first = day_first or (european and not any(b > 12 for _, b, _ in parts))
        return [dt.date(year, b, a) if day_first else dt.date(year, a, b) for a, b, year in parts]
    except ValueError:
        return None


# --- What the model sees --------------------------------------------------------
def describe(table: Table) -> str:
    """Its columns and some rows: enough to decide what to do with it, without reading it whole."""
    whole = len(table.rows) <= SHOWN_WHOLE
    columns = "\n".join(f"- {name}: {_about(table.column(i))}" for i, name in enumerate(table.columns))
    rows = table.rows if whole else table.rows[:SAMPLE]
    lines = "\n".join(" | ".join(_shown(cell) for cell in row) for row in [table.columns, *rows])
    title = "ALL ITS ROWS" if whole else f"ITS FIRST {SAMPLE} ROWS (the program has them all)"
    return f'TABLE "{table.name}": {len(table.rows)} rows\nCOLUMNS:\n{columns}\n{title}:\n{lines}'


def _about(values: list[Cell]) -> str:
    there, kind = [v for v in values if v is not None], kind_of(values)
    if not there:
        return "empty"
    if kind == "number":
        return f"number, from {min(there)} to {max(there)}, sum {total(there)}"
    if kind == "date":
        ordered = sorted(str(v) for v in there)
        return f"date, from {ordered[0]} to {ordered[-1]}"
    different = list(dict.fromkeys(_shown(v) for v in there))
    return f"text, {len(different)} different" + (f": {', '.join(different)}" if len(different) <= 12 else "")


def _shown(cell: Cell) -> str:
    text = "" if cell is None else " ".join(str(cell).split())
    return text if len(text) <= SHOWN_CELL else text[: SHOWN_CELL - 1] + "…"


def total(values: Iterable[Cell]) -> int | float:
    """The sum, without the noise of adding decimals in binary."""
    found = [v for v in values if v is not None]
    return sum(found) if all(isinstance(v, int) for v in found) else round(sum(found), 6)

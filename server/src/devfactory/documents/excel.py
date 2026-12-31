"""A document as an Excel workbook: a sheet for each table, and one with the text that has none."""

from __future__ import annotations

import datetime as dt
import io
import re

import xlsxwriter

from devfactory.documents import style
from devfactory.documents.content import Chart, Document, Section
from devfactory.documents.data import is_number, kind_of
from devfactory.documents.style import Brand
from devfactory.documents.writing import decimals_of, is_plain

MAX_CELL = 32_767  # of Excel
MAX_WIDTH = 60
TEXT_COLUMNS = 8  # how many columns a paragraph crosses
_BAD_NAME = re.compile(r"[\[\]:*?/\\]")
_CHARTS = {"bar": "column", "line": "line", "pie": "pie"}


def render(document: Document, brand: Brand | None = None) -> bytes:
    brand = brand or Brand()
    output = io.BytesIO()
    book = xlsxwriter.Workbook(output, {"in_memory": True})
    book.set_properties({"title": document.title, "subject": document.subtitle})
    formats = _Formats(book, brand)
    used: set[str] = set()
    words = [section for section in document.sections if section.table is None]
    if words:
        _words(book, _sheet(book, document.title, used), document, words, formats)
    for section in document.sections:
        if section.table is not None:
            _table(book, _sheet(book, section.heading, used), section, formats)
    book.close()
    return output.getvalue()


class _Formats:
    def __init__(self, book: xlsxwriter.Workbook, brand: Brand) -> None:
        self._book, self.brand = book, brand
        self._made: dict[tuple, object] = {}
        self.title = book.add_format({"bold": True, "font_size": 16, "font_color": brand.title})
        self.heading = book.add_format({"bold": True, "font_size": 12, "font_color": brand.title})
        self.muted = book.add_format({"font_color": style.MUTED})
        self.text = book.add_format({"text_wrap": True, "valign": "top"})
        self.head = book.add_format({"bold": True, "font_color": brand.on_head, "bg_color": brand.head, "text_wrap": True, "valign": "vcenter"})
        self.head_number = book.add_format({"bold": True, "font_color": brand.on_head, "bg_color": brand.head, "text_wrap": True, "valign": "vcenter", "align": "right"})

    def cell(self, number_format: str, *, total: bool = False):
        key = (number_format, total)
        if key not in self._made:
            look = {"num_format": number_format, **({"align": "left"} if number_format.startswith("yyyy") else {}), **({"bold": True, "top": 1} if total else {})}
            self._made[key] = self._book.add_format(look)
        return self._made[key]


def _sheet(book: xlsxwriter.Workbook, name: str, used: set[str]):
    base = _BAD_NAME.sub(" ", " ".join(name.split())).strip("' ")[:31].strip("' ") or "Sheet"
    base = f"{base} 1" if base.lower() == "history" else base  # Excel keeps that name for itself
    name, copy = base, 2
    while name.lower() in used:
        ending = f" ({copy})"
        name, copy = base[: 31 - len(ending)] + ending, copy + 1
    used.add(name.lower())
    sheet = book.add_worksheet(name)
    sheet.hide_gridlines(2)
    return sheet


def _paragraph(sheet, row: int, text: str, look) -> int:
    """Text across several columns. Excel does not work out the height of merged cells by itself."""
    sheet.merge_range(row, 0, row, TEXT_COLUMNS - 1, "", look)
    sheet.write_string(row, 0, text[:MAX_CELL], look)
    sheet.set_row(row, 15 * (len(text) // 85 + 1))
    return row + 1


def _words(book, sheet, document: Document, sections: list[Section], formats: _Formats) -> None:
    sheet.set_column(0, TEXT_COLUMNS - 1, 12)
    sheet.fit_to_pages(1, 0)
    sheet.write_string(0, 0, document.title, formats.title)
    row = 1
    if document.subtitle:
        sheet.write_string(row, 0, document.subtitle, formats.muted)
        row += 1
    for section in sections:
        row += 1
        sheet.write_string(row, 0, section.heading, formats.heading)
        row = _texts(sheet, row + 1, section, formats)


def _texts(sheet, row: int, section: Section, formats: _Formats) -> int:
    for text in [*section.text, *(f"•  {bullet}" for bullet in section.bullets)]:
        row = _paragraph(sheet, row, text, formats.text)
    return row


def _number_format(name: str, values: list) -> str:
    kind = kind_of(values)
    if kind == "date":
        return "yyyy-mm-dd hh:mm" if any(isinstance(v, dt.datetime) for v in values) else "yyyy-mm-dd"
    if kind != "number":
        return "General"
    decimals = decimals_of(values)
    return ("0" if is_plain(name, values) else "#,##0") + ("." + "0" * decimals if decimals else "")


def _table(book, sheet, section: Section, formats: _Formats) -> None:
    table = section.table
    sheet.write_string(0, 0, section.heading, formats.title)
    head = _texts(sheet, 1, section, formats) + 1
    first, last = head + 1, head + len(table.rows)
    looks = []
    for column, name in enumerate(table.columns):
        values = table.column(column)
        looks.append(_number_format(name, values))
        sheet.write_string(head, column, name[:MAX_CELL], formats.head_number if kind_of(values) == "number" else formats.head)
        look = formats.cell(looks[-1])
        for row, value in enumerate(values, first):
            _write(sheet, row, column, value, look)
        # The width of what is seen: thousands and decimals are not in the value.
        longest = max((len(f"{v:,.2f}") if isinstance(v, float) else len(str(v)) + len(str(v)) // 4 * is_number(v) for v in values if v is not None), default=0)
        sheet.set_column(column, column, min(MAX_WIDTH, max(10, longest + 2, min(len(name) + 4, 24))))
    sheet.autofilter(head, 0, last, len(table.columns) - 1)
    if first <= 12:  # below a long text, the frozen part would fill the screen
        sheet.freeze_panes(first, 0)
    if section.totals:
        for column in range(len(table.columns)):
            look = formats.cell(looks[column], total=True)
            if column in section.totals:
                letter = xlsxwriter.utility.xl_col_to_name(column)
                # With its result, for the viewers that do not calculate.
                sheet.write_formula(last + 1, column, f"=SUM({letter}{first + 1}:{letter}{last + 1})", look, section.totals[column])
            else:
                sheet.write_string(last + 1, column, "Total" if column == 0 else "", look)
    if section.chart:
        _chart(book, sheet, section.chart, section.heading, (first, last, head), len(table.columns), formats.brand)
    sheet.set_landscape()
    sheet.fit_to_pages(1, 0)
    sheet.repeat_rows(head)


def _write(sheet, row: int, column: int, value, look) -> None:
    if value is None:
        sheet.write_blank(row, column, None, look)
    elif isinstance(value, bool):
        sheet.write_boolean(row, column, value, look)
    elif is_number(value):
        sheet.write_number(row, column, value, look)
    elif isinstance(value, dt.date) and value.year >= 1900:
        sheet.write_datetime(row, column, value, look)
    else:  # always as text: "=1+1" in the data must not become a formula
        sheet.write_string(row, column, str(value)[:MAX_CELL], look)


def _chart(book, sheet, chart: Chart, title: str, place: tuple[int, int, int], columns: int, brand: Brand) -> None:
    first, last, head = place
    drawing = book.add_chart({"type": _CHARTS[chart.kind]})
    for number, column in enumerate(chart.series_columns):
        color = brand.series[number]
        series = {
            "name": [sheet.name, head, column],
            "categories": [sheet.name, first, chart.label_column, last, chart.label_column],
            "values": [sheet.name, first, column, last, column],
        }
        if chart.kind == "line":
            series["line"] = {"color": color, "width": 2}
        elif chart.kind == "bar":
            series |= {"fill": {"color": color}, "gap": 60, "overlap": -5}
        else:
            series["points"] = [{"fill": {"color": brand.series[i]}, "border": {"color": "#FFFFFF"}} for i in range(len(chart.labels))]
            series["data_labels"] = {"percentage": True, "category": True, "separator": "\n", "position": "outside_end"}
        drawing.add_series(series)
    drawing.set_title({"name": title, "name_font": {"size": 12, "color": style.INK}, "overlay": False})
    drawing.set_legend({"none": True} if chart.kind == "pie" or len(chart.series) == 1 else {"position": "bottom"})
    if chart.kind != "pie":
        values = [v for _, column in chart.series for v in column if v is not None]
        zero = {}  # bars start there: otherwise Excel cuts them and a small difference looks large
        if chart.kind == "bar":
            zero = {"min": 0} if min(values, default=0) >= 0 else {"max": 0} if max(values) <= 0 else {}
        large = max(map(abs, values), default=0) >= 10
        drawing.set_y_axis({**zero, "num_format": "#,##0" if large else "General", "major_gridlines": {"visible": True, "line": {"color": style.LINE, "width": 0.75}}, "line": {"none": True}})
        drawing.set_x_axis({"line": {"color": style.LINE}, "text_axis": True, "label_position": "low"})
    drawing.set_size({"width": 640, "height": 360})
    sheet.insert_chart(head, columns + 1, drawing, {"description": title})

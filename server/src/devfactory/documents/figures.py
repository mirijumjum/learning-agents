"""Figures nobody gave."""

from __future__ import annotations

import datetime as dt
import re

from devfactory.documents.content import Document
from devfactory.documents.data import Cell, Table, is_number, kind_of, total

_FIGURE = re.compile(r"\d[\d.,]*\d|\d")


def figures_to_check(document: Document, request: str, tables: list[Table]) -> list[str]:
    """The figures the model wrote by itself that are neither in the request nor in the data or the tables: it may have
    worked them out well, or made them up."""
    known: set[float] = set()

    def know(value: Cell) -> None:
        if is_number(value):
            known.update(round(abs(value), places) for places in range(3))
        elif isinstance(value, dt.date):
            known.update((value.year, value.month, value.day))
        elif isinstance(value, str):
            for text in _FIGURE.findall(value):
                known.update(_readings(text))

    know(request)
    written: list[str] = [document.title, document.subtitle]
    for table in tables:
        know(len(table.rows))
        for index, name in enumerate(table.columns):
            know(name)
            cells = table.column(index)
            for cell in cells:
                know(cell)
            if kind_of(cells) == "number":
                know(total(cells))
    for section in document.sections:
        written += [section.heading, *section.text, *section.bullets]
        if section.table is None:
            continue
        for value in section.totals.values():
            know(value)
        for row in section.table.rows:
            if section.table.name:
                for cell in row:
                    know(cell)
            else:
                written += [str(cell) for cell in row if cell is not None and not isinstance(cell, dt.date)]
    found = dict.fromkeys(text for piece in written for text in _FIGURE.findall(piece))
    return [text for text in found if not _readings(text) & known and not (text.isdigit() and int(text) <= 10)]


def _readings(text: str) -> set[float]:
    """What a figure may mean: 1.234 is one thing in English and another in Spanish."""
    readings = set()
    for one in (text.replace(",", ""), text.replace(".", "").replace(",", ".")):
        try:
            readings.add(float(one))
        except ValueError:
            continue
    return readings

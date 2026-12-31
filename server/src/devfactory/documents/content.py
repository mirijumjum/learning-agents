"""What a document says, whatever its format: a title and sections with text, a table and a chart."""

from __future__ import annotations

from dataclasses import dataclass, field

from devfactory.documents.data import Table

FORMATS = ("xlsx", "pdf", "pptx", "docx")


@dataclass
class Chart:
    kind: str
    labels: list[str]
    series: list[tuple[str, list[int | float | None]]]
    label_column: int
    series_columns: list[int]


@dataclass
class Section:
    heading: str
    text: list[str] = field(default_factory=list)
    bullets: list[str] = field(default_factory=list)
    table: Table | None = None
    totals: dict[int, int | float] = field(default_factory=dict)  # column -> its sum
    chart: Chart | None = None


@dataclass
class Document:
    format: str
    title: str
    subtitle: str
    language: str
    sections: list[Section]


class Question(Exception):
    """The model cannot make the document without knowing something first."""

"""A document as a PDF: an A4 report."""

from __future__ import annotations

import io
import math
import re
from functools import lru_cache
from pathlib import Path
from xml.sax.saxutils import escape

import pypdfium2
from reportlab.graphics import renderPDF
from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.charts.legends import Legend
from reportlab.graphics.charts.linecharts import HorizontalLineChart
from reportlab.graphics.charts.piecharts import Pie
from reportlab.graphics.shapes import Drawing
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, TableStyle
from reportlab.platypus import Table as PdfTable

from devfactory.documents import style
from devfactory.documents.content import Chart, Document, Section
from devfactory.documents.data import kind_of
from devfactory.documents.style import Brand
from devfactory.documents.text import PDFIUM
from devfactory.documents.writing import decimals_of, shorten, write_column, write_number

MAX_ROWS = 1_000  # of a table: more than that is for a spreadsheet
MAX_CELL = 300
WIDE = 7  # a table with more columns turns the page
MARGIN = 2 * cm
CHART_DPI = 200
# Regular and bold: the ones of the Docker image, Windows and macOS.
FONTS = (
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    ("C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/segoeuib.ttf"),
    ("/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
)
_KANA, _HAN, _HANGUL = re.compile("[\u3040-\u30ff]"), re.compile("[\u3400-\u9fff]"), re.compile("[\uac00-\ud7af]")


@lru_cache(maxsize=1)
def _own_fonts() -> tuple[str, str]:
    for regular, bold in FONTS:
        if Path(regular).is_file() and Path(bold).is_file():
            pdfmetrics.registerFont(TTFont("Document", regular))
            pdfmetrics.registerFont(TTFont("Document-Bold", bold))
            return "Document", "Document-Bold"
    return "Helvetica", "Helvetica-Bold"  # always there, but only for western languages


@lru_cache(maxsize=3)
def _eastern(name: str) -> str:
    pdfmetrics.registerFont(UnicodeCIDFont(name))
    return name


def _fonts_for(text: str) -> tuple[str, str]:
    """Chinese, Japanese and Korean use the fonts every PDF reader has for them."""
    for letters, name in ((_KANA, "HeiseiKakuGo-W5"), (_HANGUL, "HYGothic-Medium"), (_HAN, "STSong-Light")):
        if letters.search(text):
            return _eastern(name), _eastern(name)
    return _own_fonts()


class _Writer:
    def __init__(self, document: Document, brand: Brand) -> None:
        self.document, self.brand = document, brand
        self.font, self.bold = _fonts_for(_all_text(document))
        wide = any(s.table and len(s.table.columns) > WIDE for s in document.sections)
        self.page = landscape(A4) if wide else A4
        self.width = self.page[0] - 2 * MARGIN
        self.glyphs = getattr(pdfmetrics.getFont(self.font).face, "charToGlyph", None)
        eastern = {"wordWrap": "CJK"} if self.font not in ("Document", "Helvetica") else {}

        def look(name: str, size: float, color: str = style.INK, bold: bool = False, **more) -> ParagraphStyle:
            return ParagraphStyle(name, fontName=self.bold if bold else self.font, fontSize=size, leading=size * 1.4, textColor=HexColor(color), **eastern, **more)

        self.title = look("title", 22, brand.title, True, spaceAfter=4)
        self.subtitle = look("subtitle", 11, style.MUTED, spaceAfter=8)
        self.heading = look("heading", 14, brand.title, True, spaceBefore=14, spaceAfter=6, keepWithNext=1)
        self.text = look("text", 10, spaceAfter=6)
        self.bullet = look("bullet", 10, spaceAfter=3, leftIndent=14, bulletIndent=3)
        self.note = look("note", 8, style.MUTED, spaceBefore=3)
        size = 7.5 if wide else 8.5
        self.cell, self.number = look("cell", size), look("number", size, alignment=TA_RIGHT)
        self.head, self.head_number = look("head", size, brand.on_head, True), look("head_number", size, brand.on_head, True, alignment=TA_RIGHT)
        self.total, self.total_number = look("total", size, bold=True), look("total_number", size, bold=True, alignment=TA_RIGHT)

    def plain(self, text: str) -> str:
        """Without what the font cannot draw, which would come out as a box."""
        return text if self.glyphs is None else "".join(c for c in text if ord(c) in self.glyphs or c.isspace())

    def paragraph(self, text: str, look: ParagraphStyle, **more) -> Paragraph:
        return Paragraph(escape(self.plain(text)), look, **more)

    def render(self) -> bytes:
        output = io.BytesIO()
        pages = SimpleDocTemplate(
            output, pagesize=self.page, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=MARGIN, bottomMargin=MARGIN,
            title=self.document.title, subject=self.document.subtitle, author="", lang=self.document.language or None,
        )  # fmt: skip
        story: list = []
        if self.brand.logo:
            width, height = self.brand.logo_size(5 * cm, 1.8 * cm)
            story += [Image(self.brand.logo, width, height, hAlign="LEFT"), Spacer(1, 10)]
        story.append(self.paragraph(self.document.title, self.title))
        if self.document.subtitle:
            story.append(self.paragraph(self.document.subtitle, self.subtitle))
        for section in self.document.sections:
            story += self.section(section)
        pages.build(story, onFirstPage=self.footer, onLaterPages=self.footer)
        return output.getvalue()

    def footer(self, canvas, pages) -> None:
        canvas.saveState()
        canvas.setFont(self.font, 8)
        canvas.setFillColor(HexColor(style.MUTED))
        canvas.drawString(MARGIN, 1.1 * cm, shorten(self.plain(self.document.title), 90))
        canvas.drawRightString(self.page[0] - MARGIN, 1.1 * cm, str(pages.page))
        canvas.restoreState()

    def section(self, section: Section) -> list:
        story = [self.paragraph(section.heading, self.heading)]
        story += [self.paragraph(text, self.text) for text in section.text]
        story += [self.paragraph(text, self.bullet, bulletText="•") for text in section.bullets]
        if section.chart:
            chart = [self.chart(section.chart), Spacer(1, 8)]
            # The heading goes with the chart, if there is no text between them.
            story = [KeepTogether([*story, *chart])] if len(story) == 1 else [*story, KeepTogether(chart)]
        return story + (self.table(section) if section.table else [])

    # --- Tables
    def table(self, section: Section) -> list:
        table, language = section.table, self.document.language
        numbers = [kind_of(table.column(i)) == "number" for i in range(len(table.columns))]
        columns = [[shorten(t, MAX_CELL) for t in write_column(name, table.column(i), language)][:MAX_ROWS] for i, name in enumerate(table.columns)]
        lines = [[self.paragraph(name, self.head_number if right else self.head) for name, right in zip(table.columns, numbers, strict=True)]]
        lines += [[self.paragraph(cell, self.number if right else self.cell) for cell, right in zip(row, numbers, strict=True)] for row in zip(*columns, strict=True)]
        look = [
            ("BACKGROUND", (0, 0), (-1, 0), HexColor(self.brand.head)),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [None, HexColor(style.BAND)]),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, HexColor(style.LINE)),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]
        totals = {}
        if section.totals:
            totals = {i: write_number(value, decimals_of([value, *table.column(i)]), language) for i, value in section.totals.items()}
            lines.append([self.paragraph(totals.get(i, "Total" if i == 0 else ""), self.total_number if i in totals else self.total) for i in range(len(numbers))])
            look.append(("LINEABOVE", (0, -1), (-1, -1), 1, HexColor(self.brand.head)))
        widths = self.widths([[name, *cells, totals.get(i, "")] for i, (name, cells) in enumerate(zip(table.columns, columns, strict=True))])
        story: list = [PdfTable(lines, colWidths=widths, repeatRows=1, style=TableStyle(look), hAlign="LEFT")]
        if len(table.rows) > MAX_ROWS:
            story.append(self.paragraph(f"1–{MAX_ROWS} / {len(table.rows)}", self.note))
        return [*story, Spacer(1, 8)]

    def widths(self, columns: list[list[str]]) -> list[float]:
        """What each column needs, sharing the page if it is not enough. A word is not cut unless there is no other way."""
        size, padding = self.head.fontSize, 14

        def width(text: str) -> float:
            return pdfmetrics.stringWidth(text, self.bold, size) + padding

        wanted = [min(max(map(width, cells)), 0.6 * self.width) for cells in columns]
        if sum(wanted) <= self.width:
            return wanted
        least = [min(want, max(width(word) for cell in cells for word in (cell.split() or [""]))) for cells, want in zip(columns, wanted, strict=True)]
        if sum(least) >= self.width:
            return [self.width * value / sum(least) for value in least]
        spare = (self.width - sum(least)) / (sum(wanted) - sum(least))
        return [low + (want - low) * spare for low, want in zip(least, wanted, strict=True)]

    # --- Charts
    def chart(self, chart: Chart) -> Drawing:
        height = 7.5 * cm
        drawing = Drawing(self.width, height)
        labels = [shorten(self.plain(label), 24) for label in chart.labels]
        if chart.kind == "pie":
            drawing.add(self.pie(chart, labels, height))
            return drawing
        legend_height = 18 if len(chart.series) > 1 else 0
        plot = VerticalBarChart() if chart.kind == "bar" else HorizontalLineChart()
        # The labels that do not fit side by side are turned, and in a long line only some are written.
        room = (self.width - 60) / len(labels)
        longest = max(pdfmetrics.stringWidth(label, self.font, 8) for label in labels)
        every = math.ceil(len(labels) / 24)
        turned = longest + 4 > room * every
        below = min(80, longest * 0.71 + 12) if turned else 18
        plot.x, plot.y, plot.width, plot.height = 55, below, self.width - 60, height - below - legend_height - 10
        # An empty value is a gap in a line. A bar with nothing is a bar of zero height.
        plot.data = [[0 if v is None and chart.kind == "bar" else v for v in values] for _, values in chart.series]
        names, values = plot.categoryAxis, plot.valueAxis
        names.categoryNames = [label if i % every == 0 else "" for i, label in enumerate(labels)]
        names.labels.fontName, names.labels.fontSize, names.labels.fillColor = self.font, 8, HexColor(style.MUTED)
        names.strokeColor, names.visibleTicks = HexColor(style.LINE), 0
        names.labelAxisMode = "low"  # below the plot, also with negative values
        if turned:
            names.labels.angle, names.labels.boxAnchor = 45, "ne"
        else:
            names.labels.boxAnchor, names.labels.dy = "n", -4
        self.value_axis(values, [v for row in plot.data for v in row if v is not None], from_zero=chart.kind == "bar")
        if chart.kind == "bar":
            plot.groupSpacing, plot.barSpacing = 6, 1
            plot.bars.strokeColor = None
            for number in range(len(chart.series)):
                plot.bars[number].fillColor = HexColor(self.brand.series[number])
        else:
            names.joinAxisMode = "bottom"
            for number in range(len(chart.series)):
                plot.lines[number].strokeColor, plot.lines[number].strokeWidth = HexColor(self.brand.series[number]), 2
        drawing.add(plot)
        if legend_height:
            drawing.add(self.legend([name for name, _ in chart.series], height))
        return drawing

    def value_axis(self, axis, values: list[float], *, from_zero: bool) -> None:
        low, high = min(values, default=0), max(values, default=1)
        if from_zero or low >= 0 and low < high / 2:
            low, high = min(low, 0), max(high, 0)
        step = _step((high - low) or abs(high) or 1)
        axis.valueMin, axis.valueMax, axis.valueStep = math.floor(low / step) * step, math.ceil(high / step) * step, step
        if axis.valueMin == axis.valueMax:
            axis.valueMax += step
        decimals = max(0, -math.floor(math.log10(step))) if step < 1 else 0
        axis.labelTextFormat = lambda value: write_number(value, decimals, self.document.language)
        axis.labels.fontName, axis.labels.fontSize, axis.labels.fillColor = self.font, 8, HexColor(style.MUTED)
        axis.visibleGrid, axis.gridStrokeColor, axis.gridStrokeWidth = 1, HexColor(style.LINE), 0.5
        axis.visibleAxis = axis.visibleTicks = 0

    def legend(self, names: list[str], height: float) -> Legend:
        legend = Legend()
        legend.x, legend.y, legend.boxAnchor = 55, height, "nw"
        legend.columnMaximum, legend.alignment, legend.deltax = 1, "right", 12
        legend.fontName, legend.fontSize, legend.fillColor = self.font, 8, HexColor(style.INK)
        legend.dx = legend.dy = 7
        legend.strokeWidth, legend.strokeColor = 0, None
        legend.colorNamePairs = [(HexColor(self.brand.series[i]), shorten(self.plain(name), 24)) for i, name in enumerate(names)]
        return legend

    def pie(self, chart: Chart, labels: list[str], height: float) -> Pie:
        values = [value or 0 for value in chart.series[0][1]]
        whole = sum(values) or 1
        pie = Pie()
        pie.width = pie.height = height - 40
        pie.x, pie.y = (self.width - pie.width) / 2, 20
        pie.data = values if any(values) else [1] * len(values)
        pie.labels = [f"{label} ({write_number(100 * value / whole, 1, self.document.language)} %)" for label, value in zip(labels, values, strict=True)]
        pie.sideLabels, pie.simpleLabels = 1, 0
        pie.slices.strokeColor, pie.slices.strokeWidth = HexColor("#FFFFFF"), 1.5
        pie.slices.fontName, pie.slices.fontSize, pie.slices.fontColor = self.font, 8, HexColor(style.INK)
        for number in range(len(values)):
            pie.slices[number].fillColor = HexColor(self.brand.series[number])
        return pie


def _step(span: float) -> float:
    """A round distance between the lines of the axis, for about five of them."""
    power = 10 ** math.floor(math.log10(span / 5))
    return next((n * power for n in (1, 2, 5) if n * power >= span / 5), 10 * power)


def _all_text(document: Document) -> str:
    parts = [document.title, document.subtitle]
    for section in document.sections:
        parts += [section.heading, *section.text, *section.bullets]
        if section.table:
            parts += [*section.table.columns, *(cell for row in section.table.rows[:MAX_ROWS] for cell in row if isinstance(cell, str))]
    return "\n".join(parts)


def render(document: Document, brand: Brand | None = None) -> bytes:
    return _Writer(document, brand or Brand()).render()


def chart_picture(document: Document, brand: Brand, chart: Chart, width: float) -> tuple[bytes, float]:
    """A chart as a PNG, for the formats that cannot have it otherwise, and its width by its height."""
    writer = _Writer(document, brand)
    writer.width = width
    drawing = writer.chart(chart)
    with PDFIUM:
        pages = pypdfium2.PdfDocument(renderPDF.drawToString(drawing))
        try:
            image = pages[0].render(scale=CHART_DPI / 72).to_pil().convert("RGB")
        finally:
            pages.close()
    output = io.BytesIO()
    image.save(output, "PNG", optimize=True)
    return output.getvalue(), image.width / image.height

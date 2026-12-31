"""A document as a PowerPoint presentation, with charts that can be edited there. On the company's template, if there is one."""

from __future__ import annotations

import io
import math
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE, PP_PLACEHOLDER
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Emu, Inches, Pt

from devfactory.config import ConfigError
from devfactory.documents import style
from devfactory.documents.content import Document, Section
from devfactory.documents.data import kind_of
from devfactory.documents.slide_charts import Area, add_chart, rgb
from devfactory.documents.style import Brand
from devfactory.documents.writing import decimals_of, shorten, write_column, write_number

ROWS = 12  # of a table in one slide
TABLE_SLIDES = 4  # more than that nobody looks at: the rest is for a spreadsheet
MAX_CELL = 90
LINES = 13  # of text in one slide
CHARS = 105  # in a line across the whole slide
TITLES = (PP_PLACEHOLDER.TITLE, PP_PLACEHOLDER.CENTER_TITLE)
MARGIN = Inches(0.6)


class _Deck:
    def __init__(self, document: Document, brand: Brand, template: str) -> None:
        self.document, self.brand = document, brand
        self.own = not template  # our own look
        self.deck = open_template(template) if template else Presentation()
        if self.own:
            self.deck.slide_width, self.deck.slide_height = Inches(13.333), Inches(7.5)
        layouts = list(self.deck.slide_layouts)
        self.cover = next((layout for layout in layouts if _kinds(layout) & {PP_PLACEHOLDER.SUBTITLE}), layouts[0])
        # With a title and as little else as possible: the rest is put by us.
        titled = [layout for layout in layouts if layout is not self.cover and _kinds(layout) & set(TITLES)]
        self.inside = min(titled, key=lambda layout: len(_kinds(layout) - set(TITLES)), default=layouts[-1])

    def render(self) -> bytes:
        self.first_slide()
        for section in self.document.sections:
            self.section(section)
        self.deck.core_properties.title = self.document.title[:255]
        self.deck.core_properties.author = ""
        output = io.BytesIO()
        self.deck.save(output)
        return output.getvalue()

    # --- Slides
    def first_slide(self) -> None:
        slide = self.deck.slides.add_slide(self.cover)
        subtitle = next((p for p in slide.placeholders if p.placeholder_format.type == PP_PLACEHOLDER.SUBTITLE), None)
        width = self.deck.slide_width - 2 * MARGIN
        if self.own:
            slide.background.fill.solid()
            slide.background.fill.fore_color.rgb = rgb(self.brand.head)
        if slide.shapes.title is not None:
            slide.shapes.title.text = self.document.title
            if self.own:
                self.place(slide.shapes.title, Area(MARGIN, Inches(2.2), width, Inches(1.8)), 40, self.brand.on_head, MSO_ANCHOR.BOTTOM)
        if subtitle is not None and self.document.subtitle:
            subtitle.text = self.document.subtitle
            if self.own:
                self.place(subtitle, Area(MARGIN, Inches(4.15), width, Inches(1)), 20, "#D5DEEA" if self.brand.on_head == style.WHITE else style.INK, MSO_ANCHOR.TOP)
        _remove_empty(slide)
        if self.own and self.brand.logo:
            # On white: a logo is seldom made for a dark color.
            size = [int(value) for value in self.brand.logo_size(Inches(2.4), Inches(0.9))]
            gap = Inches(0.15)
            plate = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, MARGIN, Inches(0.6), size[0] + 2 * gap, size[1] + 2 * gap)
            plate.fill.solid()
            plate.fill.fore_color.rgb = rgb(style.WHITE)
            plate.line.fill.background()
            plate.shadow.inherit = False
            picture = slide.shapes.add_picture(self.brand.logo, MARGIN + gap, Inches(0.6) + gap, *size)
            picture._element.nvPicPr.cNvPr.set("descr", "Logo")

    @staticmethod
    def place(shape, area: Area, size: int, color: str, anchor) -> None:
        shape.left, shape.top, shape.width, shape.height = area.left, area.top, area.width, area.height
        shape.text_frame.word_wrap = True
        shape.text_frame.vertical_anchor = anchor
        for paragraph in shape.text_frame.paragraphs:
            paragraph.alignment = PP_ALIGN.LEFT
            _write(paragraph, size, color, bold=size > 20)

    def slide(self, title: str):
        """A slide with its title, and the room there is below."""
        slide = self.deck.slides.add_slide(self.inside)
        width, height = self.deck.slide_width, self.deck.slide_height
        head = slide.shapes.title
        bottom = Inches(0.4)
        if head is not None:
            head.text = title
            if self.own:
                self.place(head, Area(MARGIN, Inches(0.4), width - 2 * MARGIN, Inches(0.9)), 28 if len(title) < 60 else 22, self.brand.title, MSO_ANCHOR.MIDDLE)
            bottom = head.top + head.height
        _remove_empty(slide)
        top = bottom + Inches(0.15)
        if top > height * 0.6:  # a template with its title below: there is no knowing where the rest goes
            top = Inches(0.4)
        return slide, Area(MARGIN, top, width - 2 * MARGIN, height - top - Inches(0.6))

    def section(self, section: Section) -> None:
        texts = [*((text, False) for text in section.text), *((text, True) for text in section.bullets)]
        together = section.chart is not None and texts and sum(_lines(text, CHARS * 0.4) for text, _ in texts) <= LINES
        if together:
            slide, area = self.slide(section.heading)
            left, right = area.halves()
            self.words(slide, left, texts)
            add_chart(slide, right, section.chart, section.heading, self.brand)
        else:
            for page in _pages(texts):
                slide, area = self.slide(section.heading)
                self.words(slide, area, page)
            if section.chart:
                slide, area = self.slide(section.heading)
                add_chart(slide, area, section.chart, section.heading, self.brand)
        if section.table and not _all_in_chart(section):
            self.tables(section)

    @staticmethod
    def words(slide, area: Area, texts: list[tuple[str, bool]]) -> None:
        frame = slide.shapes.add_textbox(area.left, area.top, area.width, area.height).text_frame
        frame.word_wrap = True
        for number, (text, bullet) in enumerate(texts):
            paragraph = frame.paragraphs[0] if number == 0 else frame.add_paragraph()
            paragraph.text = text
            paragraph.space_after = Pt(8)
            _write(paragraph, 18)
            if bullet:
                _bullet(paragraph)

    # --- Tables
    def tables(self, section: Section) -> None:
        table, language = section.table, self.document.language
        shown = table.rows[: ROWS * TABLE_SLIDES]
        columns = [[shorten(t, MAX_CELL) for t in write_column(name, table.column(i), language)][: len(shown)] for i, name in enumerate(table.columns)]
        numbers = [kind_of(table.column(i)) == "number" for i in range(len(table.columns))]
        rows = [list(row) for row in zip(*columns, strict=True)]
        total = None
        if section.totals:
            total = [
                write_number(section.totals[i], decimals_of([section.totals[i], *table.column(i)]), language) if i in section.totals else "Total" if i == 0 else ""
                for i in range(len(table.columns))
            ]
        for start in range(0, len(rows), ROWS):
            slide, area = self.slide(section.heading)
            page = rows[start : start + ROWS]
            last = start + ROWS >= len(rows)
            lines = [table.columns, *page, *([total] if last and total else [])]
            self.table(slide, area, lines, numbers, with_total=bool(last and total))
            if len(table.rows) > ROWS:
                box = slide.shapes.add_textbox(area.left, area.top + area.height, area.width, Inches(0.35))
                paragraph = box.text_frame.paragraphs[0]
                paragraph.text = f"{start + 1}–{start + len(page)} / {len(table.rows)}"
                paragraph.alignment = PP_ALIGN.RIGHT
                _write(paragraph, 11, style.MUTED)

    def table(self, slide, area: Area, lines: list[list[str]], numbers: list[bool], *, with_total: bool) -> None:
        # A long text takes two lines: then every letter is smaller.
        widest = [max(len(line[i]) for line in lines) for i in range(len(numbers))]
        size = 14 if sum(widest) < 90 else 12 if sum(widest) < 130 else 10
        height = min(Inches(0.42), area.height // len(lines))
        shape = slide.shapes.add_table(len(lines), len(numbers), area.left, area.top, area.width, height * len(lines))
        table = shape.table
        shares = [min(max(width, 6), 45) for width in widest]
        for column, share in zip(table.columns, shares, strict=True):
            column.width = Emu(int(area.width * share / sum(shares)))
        table.horz_banding = not self.own
        table.last_row = with_total
        for row, line in enumerate(lines):
            table.rows[row].height = height
            for column, text in enumerate(line):
                cell = table.cell(row, column)
                cell.text, cell.vertical_anchor = text, MSO_ANCHOR.MIDDLE
                cell.margin_top = cell.margin_bottom = Inches(0.03)
                paragraph = cell.text_frame.paragraphs[0]
                paragraph.alignment = PP_ALIGN.RIGHT if numbers[column] else PP_ALIGN.LEFT
                ink = (self.brand.on_head if row == 0 else style.INK) if self.own else None
                _write(paragraph, size, ink, bold=row == 0 or (with_total and row == len(lines) - 1))
                if self.own:
                    cell.fill.solid()
                    cell.fill.fore_color.rgb = rgb(self.brand.head if row == 0 else "#FFFFFF" if row % 2 else style.BAND)


# --- Details -------------------------------------------------------------------
def open_template(path: str):
    """The company's presentation, without its slides."""
    try:
        deck = Presentation(str(Path(path)))
    except Exception as exc:  # python-pptx raises almost anything with a damaged file
        raise ConfigError(f"DEVFACTORY_PPTX_TEMPLATE: {path} cannot be opened as a .pptx file.") from exc
    slides = deck.slides._sldIdLst
    for slide in list(slides):
        deck.part.drop_rel(slide.rId)
        slides.remove(slide)
    if not len(deck.slide_layouts):
        raise ConfigError(f"DEVFACTORY_PPTX_TEMPLATE: {path} has no slide layouts.")
    return deck


def _kinds(layout) -> set:
    furniture = (PP_PLACEHOLDER.DATE, PP_PLACEHOLDER.FOOTER, PP_PLACEHOLDER.SLIDE_NUMBER)
    return {p.placeholder_format.type for p in layout.placeholders} - set(furniture)


def _remove_empty(slide) -> None:
    """An empty placeholder is seen as "Click to add text" while editing."""
    for shape in list(slide.placeholders):
        if shape.has_text_frame and not shape.text_frame.text or not shape.has_text_frame:
            shape._element.getparent().remove(shape._element)


def _write(paragraph, size: int, color: str | None = None, *, bold: bool | None = None) -> None:
    """On each piece of text: not every program follows the font of the whole paragraph."""
    for run in paragraph.runs:
        run.font.size, run.font.bold = Pt(size), bold
        if color:
            run.font.color.rgb = rgb(color)


def _bullet(paragraph) -> None:
    properties = paragraph._p.get_or_add_pPr()
    properties.set("marL", str(Inches(0.3)))
    properties.set("indent", str(-Inches(0.3)))
    mark = properties.makeelement("{http://schemas.openxmlformats.org/drawingml/2006/main}buChar", {"char": "•"})
    properties.append(mark)


def _lines(text: str, chars: float) -> int:
    return math.ceil(len(text) / chars) + 0.5  # and the space after it


def _pages(texts: list[tuple[str, bool]]) -> list[list[tuple[str, bool]]]:
    pages: list[list[tuple[str, bool]]] = []
    room = 0.0
    for text in texts:
        lines = _lines(text[0], CHARS)
        if not pages or lines > room:
            pages.append([])
            room = LINES
        pages[-1].append(text)
        room -= lines
    return pages


def _all_in_chart(section: Section) -> bool:
    """A small chart with its labels already says everything its table does."""
    chart = section.chart
    return chart is not None and len(chart.labels) <= 12 and len(chart.series) == 1 and chart.kind == "bar" and len(section.table.columns) == 2 and not section.totals


def render(document: Document, brand: Brand | None = None, template: str = "") -> bytes:
    return _Deck(document, brand or Brand(), template).render()

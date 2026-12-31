"""A document as a Word file, with styles that can be changed there. On the company's template, if there is one."""

from __future__ import annotations

import io

import docx
from docx.enum.section import WD_ORIENT
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Emu, Pt, RGBColor

from devfactory.config import ConfigError
from devfactory.documents import pdf, style
from devfactory.documents.content import Document, Section
from devfactory.documents.data import kind_of
from devfactory.documents.style import Brand
from devfactory.documents.writing import decimals_of, shorten, write_column, write_number

FONT = "Calibri"
WIDE = 7  # a table with more columns turns the page
MAX_ROWS = 1_000
MAX_CELL = 300


def _color(value: str) -> RGBColor:
    return RGBColor.from_string(value.lstrip("#"))


class _Writer:
    def __init__(self, document: Document, brand: Brand, template: str) -> None:
        self.document, self.brand = document, brand
        self.own = not template  # our own look
        self.word = open_template(template) if template else docx.Document()
        self.names = {s.name for s in self.word.styles if s.name}
        page = self.word.sections[-1]
        if self.own:
            self._look(page)
        self.width = page.page_width - page.left_margin - page.right_margin

    def _look(self, page) -> None:
        wide = any(s.table and len(s.table.columns) > WIDE for s in self.document.sections)
        short, long = Cm(21), Cm(29.7)
        page.orientation = WD_ORIENT.LANDSCAPE if wide else WD_ORIENT.PORTRAIT
        page.page_width, page.page_height = (long, short) if wide else (short, long)
        page.left_margin = page.right_margin = page.top_margin = page.bottom_margin = Cm(2)
        for name, size, color, before, after in (
            ("Normal", 10.5, style.INK, 0, 6), ("Title", 24, self.brand.title, 0, 4), ("Subtitle", 12, style.MUTED, 0, 10),
            ("Heading 1", 15, self.brand.title, 16, 6), ("List Bullet", 10.5, style.INK, 0, 3),
        ):  # fmt: skip
            look = self.word.styles[name]
            look.font.name, look.font.size, look.font.color.rgb = FONT, Pt(size), _color(color)
            look.font.italic = False
            fonts = look.element.get_or_add_rPr().get_or_add_rFonts()
            for kind in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):  # they win over the name
                fonts.attrib.pop(qn(f"w:{kind}"), None)
            look.paragraph_format.space_before, look.paragraph_format.space_after = Pt(before), Pt(after)
        for line in self.word.styles["Title"].element.iter(qn("w:pBdr")):
            line.getparent().remove(line)
            break

    def render(self) -> bytes:
        if self.own and self.brand.logo:
            width, height = self.brand.logo_size(Cm(5), Cm(1.8))
            self.picture(self.word.add_paragraph(), self.brand.logo, "Logo", int(width), int(height))
        self.paragraph(self.document.title, "Title")
        if self.document.subtitle:
            self.paragraph(self.document.subtitle, "Subtitle")
        for section in self.document.sections:
            self.section(section)
        if self.own:
            self.footer()
        self.language()
        properties = self.word.core_properties
        properties.title, properties.subject = self.document.title[:255], self.document.subtitle[:255]
        properties.author = properties.last_modified_by = properties.comments = ""
        output = io.BytesIO()
        self.word.save(output)
        return output.getvalue()

    def paragraph(self, text: str, name: str):
        """With a style of the document. A template may not have it: then it only looks alike."""
        if name in self.names:
            return self.word.add_paragraph(text, style=name)
        paragraph = self.word.add_paragraph()
        run = paragraph.add_run(f"•  {text}" if name == "List Bullet" else text)
        if name in ("Title", "Heading 1"):
            run.bold, run.font.size = True, Pt(22 if name == "Title" else 14)
            paragraph.paragraph_format.keep_with_next = True
        return paragraph

    def section(self, section: Section) -> None:
        self.paragraph(section.heading, "Heading 1")
        for text in section.text:
            self.word.add_paragraph(text)
        for text in section.bullets:
            self.paragraph(text, "List Bullet")
        if section.chart:
            image, proportion = pdf.chart_picture(self.document, self.brand, section.chart, self.width / Pt(1))
            self.picture(self.word.add_paragraph(), io.BytesIO(image), section.heading, self.width, int(self.width / proportion))
        if section.table:
            self.table(section)

    @staticmethod
    def picture(paragraph, image, description: str, width: int, height: int) -> None:
        shape = paragraph.add_run().add_picture(image, Emu(width), Emu(height))
        shape._inline.docPr.set("descr", description)  # for screen readers

    # --- Tables
    def table(self, section: Section) -> None:
        table, language = section.table, self.document.language
        numbers = [kind_of(table.column(i)) == "number" for i in range(len(table.columns))]
        columns = [[shorten(t, MAX_CELL) for t in write_column(name, table.column(i), language)][:MAX_ROWS] for i, name in enumerate(table.columns)]
        lines = [table.columns, *(list(row) for row in zip(*columns, strict=True))]
        if section.totals:
            totals = {i: write_number(value, decimals_of([value, *table.column(i)]), language) for i, value in section.totals.items()}
            lines.append([totals.get(i, "Total" if i == 0 else "") for i in range(len(numbers))])
        made = self.word.add_table(len(lines), len(numbers))
        made.alignment = WD_TABLE_ALIGNMENT.LEFT
        if not self.own:
            made.style = next((s for s in self.word.styles if s.type == WD_STYLE_TYPE.TABLE and s.name == "Table Grid"), None) or self.word.styles.default(WD_STYLE_TYPE.TABLE)
        shares = [min(max(len(line[i]) for line in lines) + 2, 45) for i in range(len(numbers))]
        widths = [int(self.width * share / sum(shares)) for share in shares]
        for column, width in zip(made.columns, widths, strict=True):
            column.width = Emu(width)
        last = len(lines) - 1
        for number, (row, line) in enumerate(zip(made.rows, lines, strict=True)):
            whole = row._tr.get_or_add_trPr()
            whole.append(OxmlElement("w:cantSplit"))
            if number == 0:
                whole.append(OxmlElement("w:tblHeader"))  # again in every page
            for index, (cell, text) in enumerate(zip(row.cells, line, strict=True)):
                cell.width = Emu(widths[index])
                paragraph = cell.paragraphs[0]
                paragraph.paragraph_format.space_before = paragraph.paragraph_format.space_after = Pt(2)
                paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT if numbers[index] else WD_ALIGN_PARAGRAPH.LEFT
                run = paragraph.add_run(text)
                run.font.size = Pt(9 if len(numbers) <= WIDE else 8)
                run.bold = True if number == 0 or (section.totals and number == last) else None
                if self.own:
                    if number == 0:
                        run.font.color.rgb = _color(self.brand.on_head)
                    _paint(cell, self.brand.head if number == 0 else style.BAND if number % 2 == 0 else None)
        note = self.word.add_paragraph(f"1–{MAX_ROWS} / {len(table.rows)}" if len(table.rows) > MAX_ROWS else "")
        for run in note.runs:
            run.font.size, run.font.color.rgb = Pt(8), _color(style.MUTED)

    def footer(self) -> None:
        paragraph = self.word.sections[-1].footer.paragraphs[0]
        paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        run = paragraph.add_run(f"{shorten(self.document.title, 90)}  ·  ")
        number = paragraph.add_run()
        for kind, text in (("begin", ""), ("", "PAGE"), ("end", "")):
            element = OxmlElement("w:fldChar" if kind else "w:instrText")
            if kind:
                element.set(qn("w:fldCharType"), kind)
            else:
                element.text = text
            number._r.append(element)
        for piece in (run, number):
            piece.font.size, piece.font.color.rgb = Pt(8), _color(style.MUTED)

    def language(self) -> None:
        """For the spelling: otherwise every word is underlined in red."""
        if self.document.language:
            for mark in self.word.styles.element.iter(qn("w:lang")):
                mark.set(qn("w:val"), self.document.language)


def _paint(cell, background: str | None) -> None:
    properties = cell._tc.get_or_add_tcPr()
    borders = OxmlElement("w:tcBorders")
    line = OxmlElement("w:bottom")
    for name, value in (("val", "single"), ("sz", "4"), ("space", "0"), ("color", style.LINE.lstrip("#"))):
        line.set(qn(f"w:{name}"), value)
    borders.append(line)
    properties.append(borders)
    if background:
        shade = OxmlElement("w:shd")
        for name, value in (("val", "clear"), ("color", "auto"), ("fill", background.lstrip("#"))):
            shade.set(qn(f"w:{name}"), value)
        properties.append(shade)


def open_template(path: str):
    """The company's document, without what it says: its styles, its page, its header and its footer stay."""
    try:
        document = docx.Document(path)
    except Exception as exc:  # python-docx raises almost anything with a damaged file
        raise ConfigError(f"DEVFACTORY_DOCX_TEMPLATE: {path} cannot be opened as a .docx file.") from exc
    body = document.element.body
    for block in list(body):
        if block.tag != qn("w:sectPr"):
            body.remove(block)
    return document


def render(document: Document, brand: Brand | None = None, template: str = "") -> bytes:
    return _Writer(document, brand or Brand(), template).render()

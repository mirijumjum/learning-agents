"""Builds the PDF of every manual from its Markdown, which is the only source.

    python docs/pdf/build.py              all of them
    python docs/pdf/build.py Server.es    only the ones whose name contains "Server.es"

Needs reportlab (pip install reportlab) and the Calibri and Consolas fonts of Windows. It understands the
Markdown these manuals use: headings, paragraphs, nested lists, tables, code, quotes, images and links.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

from reportlab import rl_config
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, Frame, Image, PageBreak, PageTemplate, Paragraph, Preformatted, Spacer,
                                Table, TableStyle)
from reportlab.platypus.tableofcontents import TableOfContents

rl_config.invariant = 1  # the same text always gives the same file, so git only sees real changes

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
MANUALS = {
    "DevFactory-VSCode": "extensions/vscode/docs",
    "DevFactory-VisualStudio": "extensions/visual-studio/docs",
    "DevFactory-Server": "server/docs",
    "Palantir-Foundry": "docs/palantir-foundry",
}
WORDS = {"en": ("Contents", "Page"), "es": ("Índice", "Página")}

FONTS = Path("C:/Windows/Fonts")
for name, file in [("Body", "calibri.ttf"), ("Body-Bold", "calibrib.ttf"), ("Body-Italic", "calibrii.ttf"),
                   ("Body-BoldItalic", "calibriz.ttf"), ("Mono", "consola.ttf"), ("Symbol2", "seguisym.ttf")]:
    pdfmetrics.registerFont(TTFont(name, str(FONTS / file)))
pdfmetrics.registerFontFamily("Body", normal="Body", bold="Body-Bold", italic="Body-Italic", boldItalic="Body-BoldItalic")
BODY_GLYPHS = pdfmetrics.getFont("Body").face.charToGlyph
MONO_GLYPHS = pdfmetrics.getFont("Mono").face.charToGlyph

INK, NAVY, SLATE = colors.HexColor("#14171F"), colors.HexColor("#2B4C7E"), colors.HexColor("#4B5563")
STONE, SAND = colors.HexColor("#D9DDE3"), colors.HexColor("#F3F4F6")
AMBER_BG, AMBER = colors.HexColor("#FBEBCB"), colors.HexColor("#8A5A00")

PAGE_W, PAGE_H = A4
MARGIN = 20 * mm
WIDTH = PAGE_W - 2 * MARGIN


def style(name: str, font: str = "Body", size: float = 10.5, leading: float = 14.5, color=INK, **more) -> ParagraphStyle:
    return ParagraphStyle(name, fontName=font, fontSize=size, leading=leading, textColor=color, **more)


S = {
    "body": style("body", spaceAfter=6),
    "h2": style("h2", "Body-Bold", 16, 20, NAVY, spaceBefore=16, spaceAfter=6, keepWithNext=True),
    "h3": style("h3", "Body-Bold", 12.5, 16, spaceBefore=10, spaceAfter=4, keepWithNext=True),
    "cell": style("cell", size=9, leading=11.5),
    "cellh": style("cellh", "Body-Bold", 9, 11.5, colors.white),
    "quote": style("quote", size=10, leading=13.5),
    "title": style("title", "Body-Bold", 28, 34, NAVY),
    "meta": style("meta", size=12, leading=17, color=SLATE, spaceAfter=8),
    "toc0": style("toc0", "Body-Bold", 10.5, 16),
    "toc1": style("toc1", size=9.5, leading=13, leftIndent=14),
    "tochead": style("tochead", "Body-Bold", 18, 24, NAVY, spaceAfter=10),
}

ITEM = re.compile(r"^(\s*)([-*]|\d+\.)\s+(.*)")


def with_symbols(text: str, glyphs) -> str:
    """Characters the font lacks (arrows, ticks...) are taken from Segoe UI Symbol."""
    return "".join(c if ord(c) in glyphs or c.isspace() else f'<font name="Symbol2">{c}</font>' for c in text)


def inline(text: str) -> str:
    """Inline Markdown to reportlab's markup. Code goes first: nothing inside it is formatting."""
    codes: list[str] = []

    def keep(match: re.Match) -> str:
        codes.append(match.group(1))
        return f"\x00{len(codes) - 1}\x00"

    text = re.sub(r"`([^`]+)`", keep, text)
    text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    text = re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)", r'<link href="\2" color="#2B4C7E">\1</link>', text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"(?<![\w*])\*([^*]+)\*(?![\w*])", r"<i>\1</i>", text)
    text = "".join(part if part.startswith("<") else with_symbols(part, BODY_GLYPHS) for part in re.split(r"(<[^>]+>)", text))

    def code(match: re.Match) -> str:
        raw = codes[int(match.group(1))].replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        return f'<font name="Mono" size="8.8" color="#7A2E12">{raw}</font>'

    return re.sub("\x00(\\d+)\x00", code, text)


def split_row(line: str) -> list[str]:
    cells = re.split(r"(?<!\\)\|", line.strip().strip("|"))
    return [c.strip().replace("\\|", "|") for c in cells]


def table(rows: list[list[str]]) -> Table:
    count = len(rows[0])
    rows = [(row + [""] * count)[:count] for row in rows]

    def measure(text: str, bold: bool) -> float:
        plain = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
        mono = "`" in plain
        return pdfmetrics.stringWidth(re.sub(r"[`*]", "", plain), "Mono" if mono else "Body-Bold" if bold else "Body", 9)

    natural, least = [], []
    for c in range(count):
        cells = [(row[c], i == 0) for i, row in enumerate(rows)]
        natural.append(min(max(measure(t, b) for t, b in cells) + 12, 0.55 * WIDTH))
        longest = max((measure(("`" if "`" in t else "") + w, b) for t, b in cells for w in t.split()), default=0)
        least.append(min(longest + 12, 0.42 * WIDTH))
    natural = [max(n, m) for n, m in zip(natural, least)]
    if sum(natural) <= WIDTH:
        widths = [n + (WIDTH - sum(natural)) / count for n in natural]
    else:
        if sum(least) > WIDTH:
            least = [m * WIDTH * 0.95 / sum(least) for m in least]
        room = sum(n - m for n, m in zip(natural, least)) or 1
        widths = [m + (WIDTH - sum(least)) * (n - m) / room for n, m in zip(natural, least)]
    data = [[Paragraph(inline(c), S["cellh" if i == 0 else "cell"]) for c in row] for i, row in enumerate(rows)]
    result = Table(data, colWidths=widths, repeatRows=1)
    result.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, SAND]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, STONE), ("BOX", (0, 0), (-1, -1), 0.6, STONE),
        ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return result


def code_block(lines: list[str], indent: float = 0) -> Table:
    room = WIDTH - indent - 16
    size = 8.2
    fits = int(room / (0.55 * size))
    wrapped: list[str] = []
    for line in lines:
        while len(line) > fits:
            cut = line.rfind(" ", fits // 2, fits)
            cut = cut if cut > 0 else fits
            wrapped.append(line[:cut])
            line = "    " + line[cut:].lstrip()
        wrapped.append(line)
    text = Preformatted("\n".join(wrapped), style("code", "Mono", size, size * 1.35))
    return boxed(text, SAND, [("BOX", (0, 0), (-1, -1), 0.5, STONE)], indent)


def boxed(content, background, extra: list, indent: float = 0) -> Table:
    box = Table([[content]], colWidths=[WIDTH - indent], hAlign="RIGHT")
    box.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), background), ("LEFTPADDING", (0, 0), (-1, -1), 8),
                             ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 7), *extra]))
    return box


def image(path: Path) -> Image:
    width, height = ImageReader(str(path)).getSize()
    return Image(str(path), width=WIDTH, height=WIDTH * height / width)


class Manual(BaseDocTemplate):
    def __init__(self, target: Path, title: str, page_word: str) -> None:
        super().__init__(str(target), pagesize=A4, title=title, author="DevFactory")
        self.heading, self.page_word, self.anchors = title, page_word, 0
        frame = Frame(MARGIN, 22 * mm, WIDTH, PAGE_H - MARGIN - 22 * mm, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        self.addPageTemplates([PageTemplate(id="page", frames=[frame], onPage=self.footer)])

    def beforeDocument(self) -> None:
        self.anchors = 0

    def footer(self, canvas, _doc) -> None:
        if canvas.getPageNumber() == 1:
            return
        canvas.saveState()
        canvas.setFont("Body", 8.5)
        canvas.setFillColor(SLATE)
        canvas.drawString(MARGIN, 12 * mm, self.heading)
        canvas.drawRightString(PAGE_W - MARGIN, 12 * mm, f"{self.page_word} {canvas.getPageNumber()}")
        canvas.restoreState()

    def afterFlowable(self, flowable) -> None:
        if isinstance(flowable, Paragraph) and flowable.style.name in ("h2", "h3"):
            level = 0 if flowable.style.name == "h2" else 1
            self.anchors += 1
            key = f"section-{self.anchors}"
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(flowable.getPlainText(), key, level, closed=level == 0)
            self.notify("TOCEntry", (level, flowable.getPlainText().replace("&", "&amp;").replace("<", "&lt;"), self.page, key))


def starts_block(line: str) -> bool:
    return not line.strip() or bool(ITEM.match(line)) or line.lstrip().startswith(("```", "#", "|", ">", "![")) or line.strip() == "---"


def blocks(lines: list[str], base: Path) -> list:
    """Everything after the cover and the index."""
    story: list = []
    depth_indents: list[int] = []  # columns of the open list levels
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        column = len(line) - len(line.lstrip())
        if not stripped or stripped == "---":
            i += 1
            continue
        item = ITEM.match(line)
        if not item and column == 0:
            depth_indents = []
        inside = 15 * len([c for c in depth_indents if c < column])
        if stripped.startswith("```"):
            body = []
            i += 1
            while not lines[i].strip().startswith("```"):
                body.append(lines[i][column:])
                i += 1
            i += 1
            story += [Spacer(1, 2), code_block(body, inside), Spacer(1, 8)]
        elif stripped.startswith("#"):
            level, text = re.match(r"(#+)\s+(.*)", stripped).groups()
            story.append(Paragraph(inline(text), S["h2" if len(level) == 2 else "h3"]))
            i += 1
        elif stripped.startswith("!["):
            story += [Spacer(1, 4), image(base / re.search(r"\(([^)]+)\)", stripped).group(1)), Spacer(1, 8)]
            i += 1
        elif stripped.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                if not re.match(r"^\|[\s:|-]+\|$", lines[i].strip()):
                    rows.append(split_row(lines[i]))
                i += 1
            story += [Spacer(1, 2), table(rows), Spacer(1, 10)]
        elif stripped.startswith(">"):
            quote = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                quote.append(lines[i].strip()[1:].strip())
                i += 1
            story += [Spacer(1, 2), boxed(Paragraph(inline(" ".join(quote)), S["quote"]), AMBER_BG,
                                          [("LINEBEFORE", (0, 0), (0, -1), 3, AMBER)]), Spacer(1, 9)]
        else:
            text = item.group(3) if item else stripped
            i += 1
            while i < len(lines) and not starts_block(lines[i]):
                text += " " + lines[i].strip()
                i += 1
            if item:
                depth_indents = [c for c in depth_indents if c < column] + [column]
                left = 15 * len(depth_indents)
                bullet = item.group(2) if item.group(2)[0].isdigit() else "•"
                story.append(Paragraph(inline(text), style("item", leftIndent=left, bulletIndent=left - 13, spaceAfter=3), bulletText=bullet))
            else:
                story.append(Paragraph(inline(text), style("inside", leftIndent=inside, spaceAfter=6) if inside else S["body"]))
    return story


def build(source: Path, target: Path, language: str) -> None:
    lines = source.read_text(encoding="utf-8").splitlines()
    contents_word, page_word = WORDS[language]
    title = lines[0].removeprefix("# ").strip()
    start = lines.index(f"## {contents_word}")
    cover = [Paragraph(inline(title), S["title"]), Spacer(1, 8 * mm)]
    for paragraph in "\n".join(lines[1:start]).strip().split("\n\n"):
        text = " ".join(part.strip().removeprefix(">").strip() for part in paragraph.splitlines())
        text = re.sub(r"\s*·\s*\[[^\]]+\]\(manual\.\w+\.md\)", "", text)  # the link to the other language
        cover.append(Paragraph(inline(text), S["meta"]))
    index = TableOfContents()
    index.levelStyles = [S["toc0"], S["toc1"]]
    index.dotsMinLevel = 0
    first = next(n for n in range(start + 1, len(lines)) if lines[n].startswith("## "))
    story = [Spacer(1, 55 * mm), *cover, PageBreak(), Paragraph(contents_word, S["tochead"]), index, PageBreak()]
    Manual(target, title, page_word).multiBuild(story + blocks(lines[first:], source.parent))
    print(target.relative_to(ROOT))


def main() -> None:
    wanted = sys.argv[1] if len(sys.argv) > 1 else ""
    for name, folder in MANUALS.items():
        for language in WORDS:
            if wanted in f"{name}.{language}":
                build(ROOT / folder / f"manual.{language}.md", OUT / f"{name}.{language}.pdf", language)


if __name__ == "__main__":
    main()

"""Convierte un .md de esta carpeta en un PDF (portada, indice, tablas, codigo, figuras).

Uso:  python diagramas.py && python build_pdf.py 01-Palantir-Foundry.md --footer "..."
Necesita: pip install reportlab pymupdf   (fuentes Calibri y Consolas de Windows)
El .md es la fuente unica; este script solo maneja el subconjunto de Markdown que usa el manual.
"""

from __future__ import annotations

import re
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, Frame, Image, KeepTogether, PageBreak, PageTemplate, Paragraph,
                                Preformatted, Spacer, Table, TableStyle)
from reportlab.platypus.tableofcontents import TableOfContents

HERE = Path(__file__).parent
import argparse

_ap = argparse.ArgumentParser()
_ap.add_argument("src")
_ap.add_argument("out", nargs="?")
_ap.add_argument("--footer", default="")
_ap.add_argument("--page", default="Página")
_ap.add_argument("--toc", default="Índice")
_ARGS = _ap.parse_args()
SRC = Path(_ARGS.src).resolve()
OUT = Path(_ARGS.out).resolve() if _ARGS.out else SRC.with_suffix(".pdf")
BASE = SRC.parent

FONTS = Path("C:/Windows/Fonts")
for name, file in [("Body", "calibri.ttf"), ("Body-Bold", "calibrib.ttf"), ("Body-Italic", "calibrii.ttf"),
                   ("Body-BoldItalic", "calibriz.ttf"), ("Mono", "consola.ttf")]:
    pdfmetrics.registerFont(TTFont(name, str(FONTS / file)))
pdfmetrics.registerFontFamily("Body", normal="Body", bold="Body-Bold", italic="Body-Italic", boldItalic="Body-BoldItalic")

INK = colors.HexColor("#14171F")
NAVY = colors.HexColor("#2B4C7E")
SLATE = colors.HexColor("#4B5563")
STONE = colors.HexColor("#D9DDE3")
SAND = colors.HexColor("#F3F4F6")
AMBER_BG, AMBER = colors.HexColor("#FBEBCB"), colors.HexColor("#8A5A00")
CODE_BG = colors.HexColor("#F1F3F6")

PAGE_W, PAGE_H = A4
MARGIN = 20 * mm
FRAME_W = PAGE_W - 2 * MARGIN

S = {
    "body": ParagraphStyle("body", fontName="Body", fontSize=10.5, leading=14.5, textColor=INK, spaceAfter=5),
    "h2": ParagraphStyle("h2", fontName="Body-Bold", fontSize=16, leading=20, textColor=NAVY, spaceBefore=14, spaceAfter=6,
                         keepWithNext=True),
    "h3": ParagraphStyle("h3", fontName="Body-Bold", fontSize=12.5, leading=16, textColor=INK, spaceBefore=11, spaceAfter=4,
                         keepWithNext=True),
    "cell": ParagraphStyle("cell", fontName="Body", fontSize=9, leading=11.5, textColor=INK),
    "cellh": ParagraphStyle("cellh", fontName="Body-Bold", fontSize=9, leading=11.5, textColor=colors.white),
    "li": ParagraphStyle("li", parent=None, fontName="Body", fontSize=10.5, leading=14.5, textColor=INK, leftIndent=14,
                         bulletIndent=2, spaceAfter=2),
    "quote": ParagraphStyle("quote", fontName="Body", fontSize=10, leading=13.5, textColor=INK),
    "title": ParagraphStyle("title", fontName="Body-Bold", fontSize=26, leading=32, textColor=NAVY),
    "meta": ParagraphStyle("meta", fontName="Body", fontSize=11.5, leading=17, textColor=SLATE),
    "toc0": ParagraphStyle("toc0", fontName="Body-Bold", fontSize=10.5, leading=15, leftIndent=0),
    "toc1": ParagraphStyle("toc1", fontName="Body", fontSize=9.5, leading=13, leftIndent=14),
    "tochead": ParagraphStyle("tochead", fontName="Body-Bold", fontSize=18, leading=24, textColor=NAVY, spaceAfter=10),
}


def inline(text: str) -> str:
    """Markdown en linea -> marcado de Paragraph."""
    text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"`([^`]+)`", lambda m: f'<font name="Mono" size="9" color="#7A2E12">{m.group(1)}</font>', text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"(?<![\w*])\*([^*]+)\*(?![\w*])", r"<i>\1</i>", text)
    return text


def split_row(line: str) -> list[str]:
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|") and not line.endswith("\\|"):
        line = line[:-1]
    cells = re.split(r"(?<!\\)\|", line)
    return [c.strip().replace("\\|", "|") for c in cells]


def make_table(rows: list[list[str]]) -> Table:
    ncols = len(rows[0])
    data = []
    for i, row in enumerate(rows):
        row = (row + [""] * ncols)[:ncols]
        style = S["cellh"] if i == 0 else S["cell"]
        data.append([Paragraph(inline(c), style) for c in row])
    # anchos: cada columna cabe su palabra mas larga; el resto se reparte segun el contenido
    def plain(c: str) -> str:
        return re.sub(r"[`*]", "", c)

    def width(c: str, bold: bool) -> float:
        return pdfmetrics.stringWidth(plain(c), "Body-Bold" if bold else "Body", 9)

    nat, minw = [], []
    for c in range(ncols):
        cells = [r[c] if c < len(r) else "" for r in rows]
        nat.append(min(max(width(x, i == 0) for i, x in enumerate(cells)) + 12, 0.5 * FRAME_W))
        minw.append(max(max((width(w, i == 0) for w in plain(x).split()), default=0) for i, x in enumerate(cells)) + 12)
    if sum(minw) > FRAME_W:  # palabras muy largas (rutas, URL): se reparten y Paragraph las parte
        minw = [m * FRAME_W * 0.9 / sum(minw) for m in minw]
        nat = [max(n, m) for n, m in zip(nat, minw)]
    if sum(nat) <= FRAME_W:
        extra = (FRAME_W - sum(nat)) / ncols
        widths = [n + extra for n in nat]
    else:
        spare = FRAME_W - sum(minw)
        room = sum(n - m for n, m in zip(nat, minw)) or 1
        widths = [m + spare * (n - m) / room for n, m in zip(nat, minw)]
    t = Table(data, colWidths=widths, repeatRows=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, SAND]),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, STONE),
        ("BOX", (0, 0), (-1, -1), 0.6, STONE),
        ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return t


def make_code(lines: list[str]) -> list[Table]:
    # Letra entre 6.6 y 8.2 puntos para que quepa la linea mas larga; si aun asi no cabe, se parte.
    longest = max((len(ln) for ln in lines), default=1)
    size = max(6.6, min(8.2, (FRAME_W - 16) / (0.55 * longest)))
    width = int((FRAME_W - 16) / (0.55 * size))
    wrapped: list[str] = []
    for ln in lines:
        while len(ln) > width:
            cut = ln.rfind(" ", width // 2, width)
            cut = cut if cut > 0 else width
            wrapped.append(ln[:cut])
            ln = "    " + ln[cut:].lstrip()
        wrapped.append(ln)
    style = ParagraphStyle("code", fontName="Mono", fontSize=size, leading=size * 1.3, textColor=INK)
    # Una tabla de una sola celda no se puede partir entre paginas: los bloques largos van en trozos
    # de 24 lineas, para que el texto fluya y no queden paginas casi vacias.
    per_page = len(wrapped) if len(wrapped) <= 40 else 24
    tables = []
    for start in range(0, len(wrapped), per_page):
        t = Table([[Preformatted("\n".join(wrapped[start:start + per_page]), style)]], colWidths=[FRAME_W])
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), CODE_BG), ("BOX", (0, 0), (-1, -1), 0.5, STONE),
                               ("LEFTPADDING", (0, 0), (-1, -1), 8),
                               ("TOPPADDING", (0, 0), (-1, -1), 6 if start == 0 else 0),
                               ("BOTTOMPADDING", (0, 0), (-1, -1), 6 if start + per_page >= len(wrapped) else 0)]))
        tables.append(t)
    return tables


def make_quote(text: str) -> Table:
    t = Table([[Paragraph(inline(text), S["quote"])]], colWidths=[FRAME_W])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), AMBER_BG), ("LINEBEFORE", (0, 0), (0, -1), 3, AMBER),
                           ("LEFTPADDING", (0, 0), (-1, -1), 10), ("TOPPADDING", (0, 0), (-1, -1), 6),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    return t


def make_image(path: Path) -> Image:
    w, h = ImageReader(str(path)).getSize()
    width = FRAME_W
    img = Image(str(path), width=width, height=width * h / w)
    img.hAlign = "CENTER"
    return img


class Doc(BaseDocTemplate):
    def __init__(self, filename: str, title: str) -> None:
        super().__init__(filename, pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=MARGIN, bottomMargin=22 * mm,
                         title=title, author="")
        frame = Frame(MARGIN, 22 * mm, FRAME_W, PAGE_H - MARGIN - 22 * mm, id="f", leftPadding=0, rightPadding=0,
                      topPadding=0, bottomPadding=0)
        self.addPageTemplates([PageTemplate(id="p", frames=[frame], onPage=self._furniture)])

    def _furniture(self, canvas, doc) -> None:
        if doc.page == 1:
            return
        canvas.saveState()
        canvas.setFont("Body", 8.5)
        canvas.setFillColor(SLATE)
        canvas.drawString(MARGIN, 12 * mm, _ARGS.footer)
        canvas.drawRightString(PAGE_W - MARGIN, 12 * mm, f"{_ARGS.page} {doc.page}")
        canvas.restoreState()

    def afterFlowable(self, flowable) -> None:
        if isinstance(flowable, Paragraph) and flowable.style.name in ("h2", "h3"):
            level = 0 if flowable.style.name == "h2" else 1
            text = flowable.getPlainText()
            key = f"h{self.seq.nextf('toc')}"
            self.canv.bookmarkPage(key)
            self.notify("TOCEntry", (level, text, self.page, key))


def parse(md: str) -> list:
    lines = md.splitlines()
    story: list = []
    title, meta = "", []
    i = 0
    cover_done = False
    while i < len(lines):
        ln = lines[i]
        if ln.startswith("# ") and not title:
            title = ln[2:].strip()
            i += 1
            continue
        if not cover_done and title and ln.startswith("## "):
            cover_done = True
            story += [Spacer(1, 60 * mm), Paragraph(inline(title), S["title"]), Spacer(1, 10 * mm)]
            for m in meta:
                story.append(Paragraph(inline(m), S["meta"]))
            story.append(PageBreak())
            toc = TableOfContents()
            toc.levelStyles = [S["toc0"], S["toc1"]]
            toc.dotsMinLevel = 0
            story += [Paragraph(_ARGS.toc, S["tochead"]), toc, PageBreak()]
        if not cover_done:
            if ln.strip():
                meta.append(ln.strip())
            i += 1
            continue
        if ln.startswith("```"):
            code = []
            i += 1
            while i < len(lines) and not lines[i].startswith("```"):
                code.append(lines[i])
                i += 1
            i += 1
            story += make_code(code) + [Spacer(1, 6)]
            continue
        if ln.startswith("## "):
            story.append(Paragraph(inline(ln[3:]), S["h2"]))
        elif ln.startswith("### "):
            story.append(Paragraph(inline(ln[4:]), S["h3"]))
        elif ln.startswith("!["):
            story += [make_image(BASE / re.match(r"!\[[^\]]*\]\(([^)]+)\)", ln).group(1)), Spacer(1, 6)]
        elif ln.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                if not re.match(r"^\|[\s:|-]+\|?$", lines[i]):
                    rows.append(split_row(lines[i]))
                i += 1
            story += [make_table(rows), Spacer(1, 8)]
            continue
        elif ln.startswith(">"):
            quote = []
            while i < len(lines) and lines[i].startswith(">"):
                quote.append(lines[i].lstrip("> ").strip())
                i += 1
            story += [make_quote(" ".join(quote)), Spacer(1, 8)]
            continue
        elif re.match(r"^\d+\. ", ln):
            n = re.match(r"^(\d+)\. (.*)", ln)
            story.append(Paragraph(inline(n.group(2)), S["li"], bulletText=f"{n.group(1)}."))
        elif ln.startswith("- "):
            story.append(Paragraph(inline(ln[2:]), S["li"], bulletText="\u2022"))
        elif ln.strip():
            story.append(Paragraph(inline(ln), S["body"]))
        i += 1
    return story


def main() -> None:
    md = SRC.read_text(encoding="utf-8")
    title = next((ln[2:].strip() for ln in md.splitlines() if ln.startswith("# ")), SRC.stem)
    Doc(str(OUT), title).multiBuild(parse(md))
    print(OUT)


if __name__ == "__main__":
    main()

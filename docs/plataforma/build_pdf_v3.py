"""Builds Agent-Platform-Alternatives-v3.pdf (English, prose-led edition).

Usage:  python build_pdf_v3.py [output.pdf]
Needs:  pip install reportlab
Embeds architecture-diagram.png (the diagram supplied by the project owner).
Figures come from docs/plataforma/02-costes.md and docs/ALTERNATIVAS.md (prices checked 10 Nov 2026).
Fonts: Calibri (Windows). Page furniture: page number only.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

from reportlab.graphics.shapes import Circle, Drawing, Line, Polygon, Rect, String
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate,
    CondPageBreak,
    Frame,
    Image,
    KeepTogether,
    NextPageTemplate,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("Agent-Platform-Alternatives-v3.pdf")
DIAGRAM = Path(__file__).with_name("architecture-diagram.png")

FONTS = Path("C:/Windows/Fonts")
for name, file in [("Body", "calibri.ttf"), ("Body-Bold", "calibrib.ttf"), ("Body-Italic", "calibrii.ttf"),
                   ("Body-BoldItalic", "calibriz.ttf"), ("Body-Light", "calibril.ttf")]:
    pdfmetrics.registerFont(TTFont(name, str(FONTS / file)))
pdfmetrics.registerFontFamily("Body", normal="Body", bold="Body-Bold", italic="Body-Italic", boldItalic="Body-BoldItalic")

INK = colors.HexColor("#14171F")
CORAL = colors.HexColor("#E4572E")
TEAL = colors.HexColor("#1F7A6D")
INDIGO = colors.HexColor("#2B4C7E")
SLATE = colors.HexColor("#4B5563")
STONE = colors.HexColor("#E5E1DA")
SAND = colors.HexColor("#F6F2EB")
MIST = colors.HexColor("#9CA3AF")
OK_BG, OK_FG = colors.HexColor("#DDF0E8"), colors.HexColor("#1B6B50")
PART_BG, PART_FG = colors.HexColor("#FBEBCB"), colors.HexColor("#8A5A00")
NO_BG, NO_FG = colors.HexColor("#F7D9D2"), colors.HexColor("#9B2F1C")
TEXT = colors.HexColor("#1F2530")

W, H = A4
M = 22 * mm
CW = W - 2 * M

S = {
    "body": ParagraphStyle("body", fontName="Body", fontSize=10.5, leading=15.5, textColor=TEXT, spaceAfter=7, alignment=TA_LEFT),
    "lead": ParagraphStyle("lead", fontName="Body", fontSize=12.5, leading=18, textColor=SLATE, spaceAfter=10),
    "h2": ParagraphStyle("h2", fontName="Body-Bold", fontSize=14, leading=18, textColor=INK, spaceBefore=14, spaceAfter=5),
    "h3": ParagraphStyle("h3", fontName="Body-Bold", fontSize=11, leading=15, textColor=CORAL, spaceBefore=8, spaceAfter=2),
    "bullet": ParagraphStyle("bullet", fontName="Body", fontSize=10.5, leading=15.5, leftIndent=14, bulletIndent=2, spaceAfter=3, textColor=TEXT),
    "small": ParagraphStyle("small", fontName="Body", fontSize=9.4, leading=13, textColor=TEXT),
    "smallb": ParagraphStyle("smallb", fontName="Body-Bold", fontSize=9.4, leading=13, textColor=INK),
    "cap": ParagraphStyle("cap", fontName="Body-Italic", fontSize=9, leading=12, textColor=SLATE, spaceAfter=8, spaceBefore=3),
    "label": ParagraphStyle("label", fontName="Body-Bold", fontSize=8.4, leading=11, textColor=CORAL),
    "toc": ParagraphStyle("toc", fontName="Body", fontSize=12.5, leading=24, textColor=INK),
    "secnum": ParagraphStyle("secnum", fontName="Body-Bold", fontSize=38, leading=40, textColor=colors.HexColor("#D8D2C7")),
    "sectitle": ParagraphStyle("sectitle", fontName="Body-Bold", fontSize=24, leading=28, textColor=INK),
    "kpiv": ParagraphStyle("kpiv", fontName="Body-Bold", fontSize=16, leading=19, textColor=INK),
    "kpil": ParagraphStyle("kpil", fontName="Body", fontSize=9, leading=12, textColor=SLATE),
    "cellw": ParagraphStyle("cellw", fontName="Body-Bold", fontSize=8.6, leading=10.5, textColor=colors.white),
}


def P(text: str, style: str = "body") -> Paragraph:
    return Paragraph(text, S[style])


def bullets(items: list[str]) -> list[Paragraph]:
    return [Paragraph(t, S["bullet"], bulletText="•") for t in items]


def section(num: int, title: str, lead: str | None = None) -> list:
    t = Table([[Paragraph(f"{num:02d}", S["secnum"]), Paragraph(title, S["sectitle"])]], colWidths=[24 * mm, CW - 24 * mm])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "BOTTOM"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 0)]))
    rule = Drawing(CW, 8)
    rule.add(Rect(0, 2, 26 * mm, 2.4, fillColor=CORAL, strokeColor=None))
    out = [CondPageBreak(75 * mm), t, Spacer(1, 5), rule, Spacer(1, 6)]
    if lead:
        out.append(P(lead, "lead"))
    return out


def callout(title: str, body: str, tone: str = "coral") -> Table:
    bar = {"coral": CORAL, "teal": TEAL, "indigo": INDIGO}[tone]
    inner = [Paragraph(title.upper(), ParagraphStyle("cl", parent=S["label"], textColor=bar)), Spacer(1, 3), Paragraph(body, S["body"])]
    t = Table([[inner]], colWidths=[CW])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), SAND), ("LINEBEFORE", (0, 0), (0, -1), 3.5, bar),
                           ("LEFTPADDING", (0, 0), (-1, -1), 13), ("RIGHTPADDING", (0, 0), (-1, -1), 13),
                           ("TOPPADDING", (0, 0), (-1, -1), 9), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
    return t


def kpi_row(items: list[tuple[str, str]], tone: colors.Color = INK) -> Table:
    cells = [[Paragraph(v, S["kpiv"]), Spacer(1, 2), Paragraph(l, S["kpil"])] for v, l in items]
    gap = 4 * mm
    n = len(cells)
    cw = (CW - gap * (n - 1)) / n
    cols, row = [], []
    for i, c in enumerate(cells):
        row.append(c)
        cols.append(cw)
        if i < n - 1:
            row.append("")
            cols.append(gap)
    t = Table([row], colWidths=cols)
    st = [("VALIGN", (0, 0), (-1, -1), "TOP")]
    for i in range(0, len(row), 2):
        st += [("BACKGROUND", (i, 0), (i, 0), SAND), ("LINEABOVE", (i, 0), (i, 0), 2.5, tone),
               ("LEFTPADDING", (i, 0), (i, 0), 10), ("RIGHTPADDING", (i, 0), (i, 0), 8),
               ("TOPPADDING", (i, 0), (i, 0), 9), ("BOTTOMPADDING", (i, 0), (i, 0), 9)]
    t.setStyle(TableStyle(st))
    return t


def two_cards(left: tuple[str, str], right: tuple[str, str]) -> Table:
    gap = 5 * mm
    cw = (CW - gap) / 2

    def cell(title: str, body: str, col: colors.Color):
        return [Paragraph(title.upper(), ParagraphStyle("c", parent=S["label"], textColor=col)), Spacer(1, 3), Paragraph(body, S["small"])]

    t = Table([[cell(*left, TEAL), "", cell(*right, INDIGO)]], colWidths=[cw, gap, cw])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BACKGROUND", (0, 0), (0, 0), SAND), ("BACKGROUND", (2, 0), (2, 0), SAND),
                           ("LINEABOVE", (0, 0), (0, 0), 2.5, TEAL), ("LINEABOVE", (2, 0), (2, 0), 2.5, INDIGO),
                           ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                           ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
                           ("LEFTPADDING", (1, 0), (1, 0), 0), ("RIGHTPADDING", (1, 0), (1, 0), 0)]))
    return t


def steps(items: list[tuple[str, str]]) -> Table:
    rows = [[Paragraph(f"{i}", ParagraphStyle("n", parent=S["smallb"], fontSize=11, textColor=CORAL)),
             Paragraph(f"<b>{a}.</b> {b}", S["small"])] for i, (a, b) in enumerate(items, 1)]
    t = Table(rows, colWidths=[8 * mm, CW - 8 * mm])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                           ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                           ("LINEBELOW", (0, 0), (-1, -2), 0.4, STONE)]))
    return t


def phase_head(num: str, title: str, effort: str, stage: str) -> Table:
    col = TEAL if stage == "MVP" else (INDIGO if stage == "LONG TERM" else CORAL)
    t = Table([[Paragraph(num.upper(), S["cellw"]), Paragraph(title, ParagraphStyle("pt", parent=S["cellw"], fontSize=11)),
                Paragraph(f"{stage}  ·  {effort}", ParagraphStyle("pe", parent=S["cellw"], alignment=2))]],
              colWidths=[20 * mm, CW - 62 * mm, 42 * mm])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), col), ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                           ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
    return t


def phase_foot(deliverable: str, done: str) -> Table:
    t = Table([[Paragraph(f"<b>You end with.</b> {deliverable}", S["small"]), Paragraph(f"<b>Done when.</b> {done}", S["small"])]],
              colWidths=[CW / 2, CW / 2])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), SAND), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                           ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    return t


def phase(num, title, effort, stage, goal, items, deliverable, done) -> list:
    return [KeepTogether([phase_head(num, title, effort, stage), Spacer(1, 5), P(f"<b>Goal.</b> {goal}"), steps(items),
                          Spacer(1, 4), phase_foot(deliverable, done)]), Spacer(1, 14)]


# ---------------------------------------------------------------- the one kept matrix

def coverage_matrix() -> Table:
    heads = ["Function", "A", "B", "C", "D", "E", "F", "G"]
    C, Pt, N = "Covered", "Partly", "Not covered"
    rows = [
        ("Chat and entry points (Teams, VS Code, GitHub)", [Pt, Pt, Pt, Pt, Pt, C, C]),
        ("Code review", [C, Pt, Pt, C, C, C, C]),
        ("Test generation with a real CI run", [Pt, Pt, Pt, Pt, C, C, C]),
        ("Documentation", [C, C, C, C, C, C, C]),
        ("Log analysis", [N, Pt, C, Pt, N, C, C]),
        ("Database questions", [N, Pt, C, Pt, N, C, C]),
        ("Product owner", [Pt, C, C, Pt, Pt, C, C]),
        ("Image generation", [N, Pt, C, N, C, C, Pt]),
        ("EU data residency", [Pt, Pt, Pt, N, Pt, C, C]),
        ("Cost control and audit", [C, Pt, Pt, Pt, Pt, C, C]),
        ("Evaluating the model ourselves", [Pt, Pt, N, Pt, C, C, C]),
    ]
    hs = ParagraphStyle("mh", parent=S["cellw"], textColor=INK, alignment=1, fontSize=10)
    data = [[Paragraph("FUNCTION", ParagraphStyle("mh0", parent=S["cellw"], textColor=SLATE, fontSize=8)), *[Paragraph(h, hs) for h in heads[1:]]]]
    for name, vals in rows:
        data.append([Paragraph(name, S["smallb"])] + [Paragraph(v, ParagraphStyle("v", parent=S["small"], alignment=1, fontSize=8.2, leading=10)) for v in vals])
    t = Table(data, colWidths=[62 * mm] + [(CW - 62 * mm) / 7] * 7, rowHeights=[8 * mm] + [9.2 * mm] * len(rows))
    st = [("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LINEBELOW", (0, 0), (-1, 0), 1.2, INK),
          ("LEFTPADDING", (0, 0), (0, -1), 0), ("LEFTPADDING", (1, 0), (-1, -1), 2), ("RIGHTPADDING", (1, 0), (-1, -1), 2)]
    for r, (_, vals) in enumerate(rows, 1):
        st.append(("LINEBELOW", (0, r), (-1, r), 0.4, STONE))
        for c, v in enumerate(vals, 1):
            bg, fg = {C: (OK_BG, OK_FG), Pt: (PART_BG, PART_FG), N: (NO_BG, NO_FG)}[v]
            st.append(("BACKGROUND", (c, r), (c, r), bg))
            st.append(("LINEAFTER", (c, r), (c, r), 1.5, colors.white))
            st.append(("LINEBELOW", (c, r), (c, r), 1.5, colors.white))
            t_style = data[r][c].style
            t_style.textColor = fg
    t.setStyle(TableStyle(st))
    return t


# ---------------------------------------------------------------- drawing helpers

def arrow(d: Drawing, x1, y1, x2, y2, color=SLATE, w=1.1, head=5):
    d.add(Line(x1, y1, x2, y2, strokeColor=color, strokeWidth=w))
    a = math.atan2(y2 - y1, x2 - x1)
    d.add(Polygon([x2, y2, x2 - head * math.cos(a - 0.4), y2 - head * math.sin(a - 0.4),
                   x2 - head * math.cos(a + 0.4), y2 - head * math.sin(a + 0.4)], fillColor=color, strokeColor=color, strokeWidth=0.3))


def label(d, x, y, text, size=8.5, bold=False, color=TEXT, anchor="start"):
    d.add(String(x, y, text, fontName="Body-Bold" if bold else "Body", fontSize=size, fillColor=color, textAnchor=anchor))


def hbar_chart(title: str, rows: list[tuple[str, float, colors.Color, str]], vmax: float, label_w: float = 150, height_per: float = 19) -> Drawing:
    h = len(rows) * height_per + 30
    d = Drawing(CW, h)
    label(d, 0, h - 11, title, 9.5, True, INK)
    right = CW - 46
    scale = (right - label_w) / vmax
    for i, (name, v, col, text) in enumerate(rows):
        y = h - 28 - i * height_per
        label(d, label_w - 8, y + 2.5, name, 9, False, TEXT, "end")
        d.add(Rect(label_w, y, max(v * scale, 1.5), 10, fillColor=col, strokeColor=None))
        label(d, label_w + v * scale + 5, y + 2, text, 8.5, True, SLATE)
    d.add(Line(label_w, 8, label_w, h - 20, strokeColor=STONE, strokeWidth=0.8))
    return d


def range_chart() -> Drawing:
    rows = [
        ("Proof of concept, Actions only (5 devs)", 15, 40, TEAL),
        ("Custom platform on Azure (20 devs)", 125, 150, TEAL),
        ("Custom platform, direct API + VPS (20 devs)", 70, 100, TEAL),
        ("Copilot Studio (20 devs)", 125, 246, INDIGO),
        ("Microsoft 365 Copilot with licences (20 devs)", 370, 610, INDIGO),
        ("GitHub Copilot Business + agent (20 devs)", 630, 1005, INDIGO),
        ("Self-hosted models, GPU rental (20 devs)", 233, 1085, colors.HexColor("#B7791F")),
        ("GitLab Duo (20 devs)", 1323, 3554, CORAL),
    ]
    rh = 19
    h = len(rows) * rh + 38
    d = Drawing(CW, h)
    left, right, vmax = 196, CW - 8, 1200.0
    sc = (right - left) / vmax
    label(d, 0, h - 11, "Estimated monthly cost in USD. Solid bar = low estimate, light bar = high estimate", 9.5, True, INK)
    for v in (0, 300, 600, 900, 1200):
        x = left + v * sc
        d.add(Line(x, 16, x, h - 22, strokeColor=STONE, strokeWidth=0.6))
        label(d, x, 5, f"${v:,}", 7.5, False, SLATE, "middle")
    for i, (name, lo, hi, col) in enumerate(rows):
        y = h - 30 - (i + 1) * rh + 5
        label(d, left - 7, y + 2.5, name, 9, False, TEXT, "end")
        xl, xh = left + min(lo, vmax) * sc, left + min(hi, vmax) * sc
        d.add(Rect(left, y, max(xh - left, 1), 10, fillColor=colors.Color(col.red, col.green, col.blue, alpha=0.28), strokeColor=None))
        d.add(Rect(left, y, max(xl - left, 1), 10, fillColor=col, strokeColor=None))
        txt = f"${lo:,} to {hi:,}"
        if hi > vmax:
            label(d, left + 6, y + 2.3, txt + "  (off scale)", 8, True, colors.white)
        else:
            label(d, xh + 5, y + 2, txt, 8, False, SLATE)
    return d


def stacked_chart() -> Drawing:
    cats = ["Pilot (5 devs)", "Team (20 devs)", "Department (60 devs)"]
    series = [("Model tokens", [14, 57, 170], INK), ("Containers", [8, 35, 70], TEAL), ("Database", [0, 15, 30], INDIGO),
              ("Registry, secrets, telemetry", [8, 15, 30], colors.HexColor("#B7791F")), ("Images and CI minutes", [1, 6, 34], CORAL)]
    h = 150
    d = Drawing(CW, h)
    label(d, 0, h - 11, "Where the monthly cost goes (USD, custom platform on Azure)", 9.5, True, INK)
    left, right, vmax = 118, CW - 50, 360.0
    sc = (right - left) / vmax
    for i, cat in enumerate(cats):
        y = h - 52 - i * 32
        label(d, left - 8, y + 5, cat, 9.5, True, TEXT, "end")
        x = left
        tot = 0
        for _, vals, col in series:
            wv = vals[i] * sc
            if wv > 0:
                d.add(Rect(x, y, wv, 17, fillColor=col, strokeColor=colors.white, strokeWidth=0.6))
            x += wv
            tot += vals[i]
        label(d, x + 6, y + 5, f"${tot}", 9.5, True, INK)
    lx = left
    for name, _, col in series:
        d.add(Rect(lx, 8, 9, 9, fillColor=col, strokeColor=None))
        label(d, lx + 13, 9, name, 8, False, SLATE)
        lx += 13 + len(name) * 4.1 + 14
    return d


def request_flow() -> Drawing:
    h = 112
    d = Drawing(CW, h)
    stages = [("1  Entry point", "A developer types,\nchats or comments", GREEN := TEAL),
              ("2  Adapter", "Extension, bot or\nActions workflow", TEAL),
              ("3  Backend API", "Identity, audit,\ncost limits, queue", INDIGO),
              ("4  Workflow", "Agents and tools\nin a fixed graph", INDIGO),
              ("5  Output", "Chat, diff, comment,\ncommit or PR", CORAL)]
    n = len(stages)
    gap = 9
    bw = (CW - gap * (n - 1)) / n
    for i, (t, sub, col) in enumerate(stages):
        x = i * (bw + gap)
        d.add(Rect(x, 52, bw, 40, rx=4, ry=4, fillColor=col, strokeColor=None))
        label(d, x + bw / 2, 69, t, 9.5, True, colors.white, "middle")
        for j, ln in enumerate(sub.split("\n")):
            label(d, x + bw / 2, 36 - j * 11, ln, 8.5, False, SLATE, "middle")
        if i < n - 1:
            arrow(d, x + bw + 1, 72, x + bw + gap - 1, 72, INK, 1.2, 4)
    d.add(Rect(2 * (bw + gap), 100, 2 * bw + gap, 3, fillColor=INDIGO, strokeColor=None))
    label(d, 2 * (bw + gap) + bw + gap / 2, 104, "the shared backend", 8.5, True, INDIGO, "middle")
    return d


def guardrail_layers() -> Drawing:
    layers = [("Identity", "who is asking, and what that person may see"), ("Narrow tools", "an agent can only do what its tools allow"),
              ("Validators in code", "path allow-lists, SELECT-only SQL, row limits"), ("Caps", "rounds per loop, tokens per run, budget per day"),
              ("Audit", "every run recorded with user, model, tokens, cost"), ("Kill switch", "one setting turns every trigger off")]
    h = len(layers) * 25 + 24
    d = Drawing(CW, h)
    label(d, 0, h - 11, "Guarantees live in code, not in prompts: six layers between a request and an action", 9.5, True, INK)
    for i, (t, sub) in enumerate(layers):
        y = h - 40 - i * 25
        shade = colors.Color(0.89 - i * 0.03, 0.34 + i * 0.07 if i < 4 else 0.6, 0.18 + i * 0.12 if i < 4 else 0.7)
        col = [CORAL, colors.HexColor("#C86A2A"), colors.HexColor("#B7791F"), TEAL, INDIGO, INK][i]
        inset = i * 7
        d.add(Rect(inset, y, 150, 21, fillColor=col, strokeColor=None))
        label(d, inset + 8, y + 7, f"{i + 1}  {t}", 9.5, True, colors.white)
        label(d, 200, y + 7, sub, 9, False, TEXT)
    return d


def roadmap() -> Drawing:
    rows = [("0  Decisions and accounts", 0, 0.5, TEAL), ("1  Skeleton and audit", 0.5, 1.5, TEAL), ("2  Tests workflow on GitHub", 1.5, 3.5, TEAL),
            ("3  Review and documentation agents", 3.5, 5, TEAL), ("   Pilot review: go or no-go", 5, 6, CORAL),
            ("4  Shared backend and Teams", 6, 8, INDIGO), ("5  VS Code extension", 8, 10, INDIGO), ("6  Logs and database agents", 10, 12, INDIGO),
            ("7  Product owner and images", 12, 13, INDIGO), ("8  Production readiness (in parallel)", 1.5, 13, MIST)]
    rh = 19
    h = len(rows) * rh + 58
    d = Drawing(CW, h)
    left, right, weeks = 166, CW - 6, 13.0
    sc = (right - left) / weeks
    label(d, 0, h - 11, "Build timeline in weeks, about 12 weeks of work and 13 calendar weeks", 9.5, True, INK)
    d.add(Rect(left, h - 36, 5 * sc, 11, fillColor=colors.Color(TEAL.red, TEAL.green, TEAL.blue, alpha=0.18), strokeColor=None))
    label(d, left + 2.5 * sc, h - 33, "MVP / PoC", 8.5, True, TEAL, "middle")
    d.add(Rect(left + 6 * sc, h - 36, 7 * sc, 11, fillColor=colors.Color(INDIGO.red, INDIGO.green, INDIGO.blue, alpha=0.18), strokeColor=None))
    label(d, left + 9.5 * sc, h - 33, "Long term", 8.5, True, INDIGO, "middle")
    for wk in range(0, 14, 1):
        x = left + wk * sc
        d.add(Line(x, 18, x, h - 40, strokeColor=STONE, strokeWidth=0.4))
        if wk % 2 == 0:
            label(d, x, 7, f"{wk}", 8, False, SLATE, "middle")
    label(d, right, 7, "weeks", 8, False, SLATE, "end")
    for i, (name, a, b, col) in enumerate(rows):
        y = h - 42 - (i + 1) * rh + 5
        label(d, left - 8, y + 2.5, name, 8.8, False, TEXT, "end")
        d.add(Rect(left + a * sc, y, (b - a) * sc, 10, rx=2, ry=2, fillColor=col, strokeColor=None))
    return d


def decision_flow() -> Drawing:
    h = 150
    d = Drawing(CW, h)
    def box(x, y, w, hh, text, col, fg=colors.white, size=8.8):
        d.add(Rect(x, y, w, hh, rx=4, ry=4, fillColor=col, strokeColor=None))
        for j, ln in enumerate(text.split("\n")):
            label(d, x + w / 2, y + hh / 2 + (len(text.split("\n")) - 1) * 5.5 - 3 - j * 11, ln, size, True, fg, "middle")
    box(0, 95, 122, 40, "MVP / PoC\nAgents inside GitHub Actions\n2 to 3 repositories", TEAL)
    arrow(d, 122, 115, 152, 115, INK)
    cx, cy = 200, 115
    d.add(Polygon([cx - 48, cy, cx, cy + 34, cx + 48, cy, cx, cy - 34], fillColor=SAND, strokeColor=INK, strokeWidth=1.2))
    label(d, cx, cy + 4, "Pilot metrics", 8.8, True, INK, "middle")
    label(d, cx, cy - 7, "met at week 6?", 8.8, True, INK, "middle")
    arrow(d, 248, 115, 292, 115, TEAL, 1.3)
    label(d, 270, 120, "yes", 8.5, True, TEAL, "middle")
    box(292, 95, CW - 292, 40, "Long term\nShared backend on Azure\nTeams, then VS Code", INDIGO)
    arrow(d, 200, 81, 200, 52, CORAL, 1.3)
    label(d, 208, 62, "no", 8.5, True, CORAL)
    box(120, 14, 160, 38, "Fix prompts and use cases,\nre-run the pilot, or\nbuy a product (Option A)", CORAL)
    d.add(Line(120, 33, 60, 33, strokeColor=CORAL, strokeWidth=1.2))
    arrow(d, 60, 33, 60, 95, CORAL, 1.2)
    return d


def hosting_map() -> Drawing:
    h = 220
    d = Drawing(CW, h)
    label(d, 0, h - 11, "Hosting options: effort to operate against typical monthly cost (20 developers)", 9.5, True, INK)
    left, bottom, right, top = 44, 30, CW - 12, h - 28
    d.add(Rect(left, bottom, right - left, top - bottom, fillColor=colors.HexColor("#FBF9F5"), strokeColor=STONE))
    for i in range(1, 4):
        x = left + (right - left) * i / 4
        d.add(Line(x, bottom, x, top, strokeColor=STONE, strokeWidth=0.4))
    for i in range(1, 4):
        y = bottom + (top - bottom) * i / 4
        d.add(Line(left, y, right, y, strokeColor=STONE, strokeWidth=0.4))
    label(d, (left + right) / 2, 8, "Effort to set up and operate  (low  to  high)", 8.5, False, SLATE, "middle")
    label(d, 4, (bottom + top) / 2 + 20, "USD per month", 8.5, False, SLATE)
    for v in (0, 25, 50, 75):
        y = bottom + (top - bottom) * v / 90
        label(d, left - 5, y - 2, f"{v}", 8, False, SLATE, "end")
    pts = [("GitHub Actions", 1.0, 3, TEAL), ("Azure Functions", 3.0, 6, MIST), ("Azure Container Apps", 2.0, 20, TEAL), ("Cloud Run", 2.2, 18, MIST),
           ("AWS App Runner / Fargate", 3.2, 28, MIST), ("VPS with Compose", 4.6, 9, INDIGO), ("Kubernetes (AKS)", 8.4, 78, CORAL)]
    for name, e, c, col in pts:
        x = left + (right - left) * (e / 10)
        y = bottom + (top - bottom) * (c / 90)
        d.add(Circle(x, y, 6, fillColor=col, strokeColor=colors.white, strokeWidth=1.2))
        dx, dy, anchor = {"Azure Container Apps": (-9, 8, "end"), "Cloud Run": (9, -14, "start"), "Azure Functions": (2, -17, "start"),
                          "Kubernetes (AKS)": (-9, -3, "end")}.get(name, (9, -3, "start"))
        label(d, x + dx, y + dy, name, 8.5, True, TEXT, anchor)
    return d


def risk_matrix() -> Drawing:
    risks = [(1, "Noisy agent that developers ignore", 3, 3), (2, "Tests that give false confidence", 3, 3), (3, "Prompt injection", 2, 3),
             (4, "Secrets or personal data sent to the model", 2, 3), (5, "Runaway cost", 2, 2), (6, "Unsafe SQL from the database agent", 2, 3),
             (7, "Model retired or provider down", 3, 2), (8, "Vendors ship an integrated product", 3, 2), (9, "Key person leaves", 2, 3)]
    h = 205
    d = Drawing(CW, h)
    label(d, 0, h - 11, "Risk map: likelihood against impact", 9.5, True, INK)
    gx, gy, cell = 34, 30, 52
    tints = {(1, 1): "#EEF3EA", (2, 1): "#EEF3EA", (3, 1): "#F6F0DF", (1, 2): "#EEF3EA", (2, 2): "#F6F0DF", (3, 2): "#F9E4D3",
             (1, 3): "#F6F0DF", (2, 3): "#F9E4D3", (3, 3): "#F4CFC5"}
    for (lx, iy), c in tints.items():
        d.add(Rect(gx + (lx - 1) * cell, gy + (iy - 1) * cell, cell, cell, fillColor=colors.HexColor(c), strokeColor=colors.white, strokeWidth=2))
    for i, t in enumerate(["Low", "Medium", "High"]):
        label(d, gx + i * cell + cell / 2, gy - 12, t, 8.5, False, SLATE, "middle")
        label(d, gx - 6, gy + i * cell + cell / 2 - 3, t, 8.5, False, SLATE, "end")
    label(d, gx + 1.5 * cell, 4, "Likelihood", 8.5, True, SLATE, "middle")
    label(d, 0, gy + 3 * cell + 6, "Impact", 8.5, True, SLATE)
    cells: dict[tuple[int, int], list[int]] = {}
    for n, _, lk, im in risks:
        cells.setdefault((lk, im), []).append(n)
    for (lk, im), ns in cells.items():
        for k, n in enumerate(ns):
            cx = gx + (lk - 1) * cell + 14 + (k % 3) * 18
            cy = gy + (im - 1) * cell + cell - 16 - (k // 3) * 18
            d.add(Circle(cx, cy, 8, fillColor=INK, strokeColor=None))
            label(d, cx, cy - 3, str(n), 9, True, colors.white, "middle")
    ly = h - 36
    for n, text, _, _ in risks:
        d.add(Circle(gx + 3 * cell + 24, ly + 3, 6.5, fillColor=INK, strokeColor=None))
        label(d, gx + 3 * cell + 24, ly, str(n), 8.5, True, colors.white, "middle")
        label(d, gx + 3 * cell + 36, ly, text, 9.2, False, TEXT)
        ly -= 19
    return d


# ---------------------------------------------------------------- page templates

def cover(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(INK)
    canvas.rect(0, 0, W, H, stroke=0, fill=1)
    # decorative node graph, upper right
    nodes = [(W - 120, H - 80), (W - 70, H - 120), (W - 150, H - 140), (W - 95, H - 175), (W - 40, H - 170), (W - 135, H - 215),
             (W - 60, H - 235), (W - 115, H - 268), (W - 170, H - 100), (W - 195, H - 185)]
    edges = [(0, 1), (0, 2), (1, 3), (2, 3), (3, 4), (3, 5), (4, 6), (5, 7), (6, 7), (0, 8), (2, 8), (2, 9), (5, 9), (3, 6)]
    canvas.setStrokeColor(colors.HexColor("#3A4152"))
    canvas.setLineWidth(1)
    for a, b in edges:
        canvas.line(*nodes[a], *nodes[b])
    for i, (x, y) in enumerate(nodes):
        canvas.setFillColor(CORAL if i in (3, 0) else colors.HexColor("#4A5266"))
        canvas.circle(x, y, 7 if i in (3, 0) else 5, stroke=0, fill=1)
    canvas.setFillColor(CORAL)
    canvas.rect(M, H - 40 * mm, 12 * mm, 2.2 * mm, stroke=0, fill=1)
    canvas.setFont("Body-Bold", 9)
    canvas.setFillColor(colors.HexColor("#C9CED8"))
    canvas.drawString(M, H - 34 * mm, "ENGINEERING PLATFORM  ·  DECISION DOCUMENT")
    # title block
    canvas.setFillColor(colors.white)
    canvas.setFont("Body-Bold", 40)
    y = 118 * mm
    for ln in ["Agent Platform for", "Code, Tests and", "Documentation"]:
        canvas.drawString(M, y, ln)
        y -= 16 * mm
    canvas.setFillColor(colors.HexColor("#C9CED8"))
    canvas.setFont("Body-Light", 15)
    y -= 2 * mm
    for ln in simpleSplit("Options, proposals and a step-by-step plan for a shared agent backend reachable from VS Code, Teams and GitHub.", "Body-Light", 15, W - 2 * M - 20 * mm):
        canvas.drawString(M, y, ln)
        y -= 7 * mm
    canvas.setFillColor(CORAL)
    canvas.rect(M, 52 * mm, W - 2 * M, 0.6 * mm, stroke=0, fill=1)
    meta = [("EDITION", "3.0"), ("DATE", "30 November 2026"), ("STATUS", "For decision")]
    x = M
    for k, v in meta:
        canvas.setFont("Body-Bold", 8.5)
        canvas.setFillColor(CORAL)
        canvas.drawString(x, 42 * mm, k)
        canvas.setFont("Body", 12)
        canvas.setFillColor(colors.white)
        canvas.drawString(x, 35 * mm, v)
        x += 55 * mm
    canvas.restoreState()


def page_number(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(CORAL)
    canvas.rect(M, H - 15 * mm, 8 * mm, 1.6 * mm, stroke=0, fill=1)
    canvas.setFont("Body-Bold", 9)
    canvas.setFillColor(SLATE)
    canvas.drawCentredString(W / 2, 11 * mm, str(doc.page))
    canvas.restoreState()


# ---------------------------------------------------------------- content

def build() -> None:
    doc = BaseDocTemplate(str(OUT), pagesize=A4, leftMargin=M, rightMargin=M, topMargin=24 * mm, bottomMargin=20 * mm,
                          title="Agent Platform for Code, Tests and Documentation",
                          author="Engineering Platform Team", subject="Options, proposals and implementation plan")
    body = Frame(M, 20 * mm, CW, H - 44 * mm, id="b", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([PageTemplate(id="cover", frames=[Frame(M, 20 * mm, CW, 20 * mm, id="c")], onPage=cover),
                          PageTemplate(id="body", frames=[body], onPage=page_number)])
    s: list = [Spacer(1, 1), NextPageTemplate("body"), PageBreak()]

    # ---------------------------------------------------------------- contents
    s += [Spacer(1, 6), P("Contents", "sectitle"), Spacer(1, 12)]
    toc = ["Executive summary", "The target architecture", "The options, function by function", "Our proposal, category by category",
           "The implementation plan, step by step", "What it costs", "Where to host it", "Which models to use", "Risks and how we contain them",
           "Conclusion: the MVP and the long term", "Appendix: assumptions and sources"]
    for n, t in enumerate(toc, 1):
        s.append(Paragraph(f'<font color="#E4572E"><b>{n:02d}</b></font>&nbsp;&nbsp;&nbsp;&nbsp;{t}', S["toc"]))
    s += [Spacer(1, 18),
          callout("How to read this document",
                  "If you only have ten minutes, read sections 01 and 10: they hold the recommendation and the evidence behind it in short form. "
                  "Section 02 explains the architecture diagram and how a request travels through it. Section 03 looks at each function the platform must perform "
                  "and the alternatives for it, and section 04 gives one proposal for every decision. Section 05 is the build plan. Sections 06 to 09 hold the numbers and risks. "
                  "A more detailed implementation guide, written in Spanish, lives in <i>docs/plataforma</i> in the project repository."),
          Spacer(1, 10),
          P("The figures are planning estimates, not measurements. Prices are vendor list prices checked on 10 November 2026 and change often, so they should be "
            "verified before a budget is committed. Nothing described here has been tested in a production tenant, cloud subscription or GitHub organisation.", "cap"),
          PageBreak()]

    # ---------------------------------------------------------------- 01 summary
    s += section(1, "Executive summary",
                 "We want one shared platform of AI agents that reviews code, generates and runs tests, writes documentation and helps with logs, data questions and "
                 "product refinement, reachable from the tools developers already use.")
    s += [P("Developers would reach it from <b>VS Code or Visual Studio</b>, from <b>Microsoft Teams</b> and from <b>GitHub</b>. Whatever the entry point, the work happens in one "
            "shared backend built on Microsoft Agent Framework, and the result comes back as a chat reply, a pull-request comment, a commit, an issue or a new pull request."),
          P("We compared <b>seven ways</b> to get there. Four are commercial products that need little or no code: GitHub Copilot, Copilot Studio, a Microsoft 365 Copilot agent "
            "and GitLab Duo. Three are ways of building the platform ourselves: agents that run entirely inside GitHub Actions, a shared backend in the cloud, and the same backend "
            "with self-hosted models. Products start working in days and cost from about 250 to more than 3,500 USD a month for 20 developers. Building takes longer, but a custom "
            "platform costs about 125 to 150 USD a month at the same size, covers all three entry points and keeps the data and the workflow under our control."),
          Spacer(1, 4),
          kpi_row([("4 to 6 weeks", "to a working proof of concept on GitHub"), ("about 12 weeks", "of build work for the full platform"),
                   ("125 to 150 USD", "per month for 20 developers"), ("under 0.50 USD", "target cost per pull request served")]),
          Spacer(1, 12),
          P("Our recommendation in short", "h2"),
          P("Do it in two steps and let the first one earn the second. For the <b>MVP or proof of concept</b>, run the tests workflow and a code-review agent with Microsoft Agent Framework "
            "inside GitHub Actions, on two or three pilot repositories, with no server of our own. It costs less than 40 USD a month and proves whether developers keep what the agents produce. "
            "For the <b>long term</b>, move the same agents into one container on Azure Container Apps, add Teams and then VS Code as entry points, and bring in the remaining agents "
            "from the least to the most risky. Section 10 gives the thresholds that decide whether to take the second step, and says plainly that if the only need is review and "
            "tests on GitHub for a small team, buying GitHub Copilot is the better choice."),
          callout("The one rule behind every choice",
                  "Agents may propose, never decide. They never merge, deploy or delete; every change lands on a branch or pull request that a person reviews. "
                  "Those limits are enforced in code and permissions, not left to the wording of a prompt.", "teal"),
          Spacer(1, 8)]

    # ---------------------------------------------------------------- 02 architecture
    s += section(2, "The target architecture",
                 "Figure 1 is the architecture we were asked to evaluate. This section follows a request through it, then looks at the workflow at its core.")
    s += [Image(str(DIAGRAM), width=CW, height=CW * 1664 / 2000), Spacer(1, 3),
          P("Figure 1. The target architecture, as supplied. The output marked \"????\" for VS Code is proposed in section 04.", "cap"),
          P("Read the diagram from top to bottom. Green boxes are the entry points and the adapters that connect each one to the backend. The blue area is the shared backend: "
            "Microsoft Agent Framework hosts the tests workflow (the yellow dashed box) and the independent agents on its right, and all of them use the model on the far right. "
            "Red boxes are the outputs.")]
    s += [KeepTogether([P("How one request travels", "h2"), request_flow(), Spacer(1, 2),
          P("Figure 2. The path of a request, from the person to the result.", "cap")]),
          P("A developer starts in a tool they already use: they type in VS Code, write in a Teams chat, or comment on a pull request. A thin <b>adapter</b> for each tool, "
            "a VS Code extension, a Teams bot or a GitHub Actions workflow, turns that event into one common request. The adapters hold no agent logic on purpose: an agent is written "
            "once and is then available from all three places."),
          P("The request reaches the <b>shared backend</b>, which checks who is asking, writes an audit record, applies cost limits and starts the right agent or workflow in the "
            "background. Starting in the background matters because Teams and GitHub give up waiting after about 10 to 15 seconds, while a test workflow takes minutes."),
          P("Inside the backend, <b>Microsoft Agent Framework</b> runs the agent or the workflow graph. It calls the model, calls tools, passes messages between steps and enforces "
            "the loops. A graph makes the order of steps and the retry limits explicit, instead of leaving them to the model's judgement. Agents act on the world only through "
            "narrow <b>tools</b>, such as reading a pull request, starting a workflow in Actions or posting a comment, so permissions live in the tools and not in the prompt. "
            "Finally the result returns to the place the request came from, and anything that changes code arrives as a reviewable commit or pull request."),
          P("The tests workflow, node by node", "h2"),
          P("The yellow box in Figure 1 is the heart of the platform and the best thing to build first. It has six steps, and it is worth being clear about why each is there "
            "and what could go wrong."),
          P("<b>Review Code Agent.</b> Reads the diff and the code around it and decides which behaviour needs tests. Its weakness is missing context, so it receives the pull-request "
            "description and any linked issue as the specification of what the code is supposed to do."),
          P("<b>Generate Tests Agent.</b> Writes the tests from those review notes and the function signatures, ideally without seeing the implementation. If it sees the code it tends "
            "to copy the code's own bugs into the tests, which gives a false sense of safety."),
          P("<b>Review Tests Agent.</b> A second agent that acts as a critic. It rejects trivial tests, missing assertions, tests that depend on execution order and tests that merely mirror "
            "the implementation, and sends them back to the generator. This is the first loop in the diagram, and it is capped at three rounds so it can never run away."),
          P("<b>Execute Tests Tool.</b> Plain code with no language model. It starts a workflow in GitHub Actions on a branch that holds the new tests and waits for the result. "
            "Running the tests in Actions keeps customer code in its normal CI, in an isolated disposable runner, and never inside our own service."),
          P("<b>Review Execution Results Agent.</b> Reads the CI result and decides whether the test is wrong, which sends the work back to the generator, or whether the code has a real bug, "
            "which is reported to the author. The agent may repair tests but never touches production code, so it cannot hide a real bug by weakening a test."),
          P("<b>Post comments on GitHub PR.</b> Plain code again. It publishes one summary comment and commits only test files, to a new branch, using an allow-list of test paths. "
            "Keeping the first and last practical steps as ordinary code makes them predictable and easy to audit."),
          P("The other agents", "h2"),
          P("Five independent agents sit beside the workflow. The <b>documentation agent</b> writes README files, API documentation and changelogs as a pull request, and is low risk. "
            "The <b>log analyser</b> groups errors, correlates them with recent deployments and suggests a probable cause; it reads production logs, so it needs masking of personal data. "
            "The <b>database agent</b> turns a business question into a read-only query; it is the riskiest because it touches production data. The <b>product-owner agent</b> turns an "
            "idea into user stories, acceptance criteria and open questions, always as a draft comment. The <b>image agent</b> produces illustrations, while architecture diagrams are better "
            "generated as text (for example Mermaid) and rendered, because image models invent boxes and arrows."),
          Spacer(1, 8)]

    # ---------------------------------------------------------------- 03 options by function
    s += section(3, "The options, function by function",
                 "Instead of judging seven products and builds as wholes, this section asks, for each thing the platform must do, who can do it and how well.")
    s += [P("The seven options are labelled A to G throughout the document.")]
    s += bullets([
        "<b>A. GitHub Copilot</b>: the coding agent, custom agents and code review, configured in the repository. A licence per user.",
        "<b>B. Copilot Studio</b>: a low-code agent on Power Platform, with our own tools behind an MCP or REST backend. Billed in credits.",
        "<b>C. Microsoft 365 Copilot agent</b>: a declarative agent where Copilot supplies the model and the orchestration and we supply the actions.",
        "<b>D. GitLab Duo</b>: flows and agents of the GitLab Duo Agent Platform. Built for GitLab, not GitHub.",
        "<b>E. Custom, Actions only</b>: Microsoft Agent Framework running inside GitHub Actions runners, with no service of our own.",
        "<b>F. Custom, shared backend</b>: the architecture of Figure 1 in the cloud, with models from an API.",
        "<b>G. Custom, self-hosted models</b>: option F with open-weight models on our own GPU.",
    ])
    s += [P("Chat and entry points", "h2"),
          P("People need three doors: the editor, Teams and GitHub. GitHub Copilot is strong in VS Code and on GitHub, but reaches Teams only through <i>@GitHub</i> and needs a licence for each person. "
            "Copilot Studio and a Microsoft 365 Copilot agent are natural in Teams and absent from the editor. GitLab Duo covers the IDE and GitLab. Only the custom backend offers all three "
            "from one place, while the Actions-only build offers GitHub alone. <b>Our pick:</b> GitHub first, then Teams, then VS Code, all served by one backend."),
          P("Code review", "h2"),
          P("This is where products are best, because review is what they were built for. GitHub Copilot and GitLab Duo both review pull requests well, and a custom review agent does the same "
            "with the advantage that we choose the model, the style guides it reads and the limit on how many comments it may post. <b>Our pick:</b> a custom review agent in the MVP, limited to ten "
            "comments a pull request, compared against GitHub Copilot on the same pull requests."),
          P("Test generation with a real CI run", "h2"),
          P("The sticking point is order of steps. The platform needs a loop that is guaranteed to happen: generate, review, run, review the result, repeat a bounded number of times. In a product the "
            "model decides the order, so the loop is likely but not guaranteed, and in GitLab Duo the CI result arrives after the flow has already finished. A workflow graph in our own code guarantees "
            "the order and the limits. <b>Our pick:</b> the custom workflow, with the tests executed in the repository's own GitHub Actions."),
          P("Documentation", "h2"),
          P("Every option can write documentation; the differences are small. What matters is that the output arrives as a pull request, never as a direct change to the main branch, "
            "and that changelogs and API documentation are generated from the code and not from memory. <b>Our pick:</b> a custom documentation agent opening a pull request when a change is merged."),
          P("Log analysis and database questions", "h2"),
          P("These two functions touch sensitive data, which is what separates the options. GitHub Copilot has no route to production logs or data without extra tooling. Copilot Studio and "
            "Microsoft 365 Copilot can call our tools but cannot mask personal data on the way in, and GitLab Duo reaches application logs only through a beta integration. A custom agent can mask "
            "data before it reaches the model, query a read replica through a validator that allows only safe queries, and record every query. <b>Our pick:</b> custom, added late, once masking, "
            "identity and a forbidden-action test suite exist."),
          P("Product owner", "h2"),
          P("Turning an idea into stories and acceptance criteria is a writing task that any model does reasonably well, and products such as Copilot Studio and Microsoft 365 Copilot fit it naturally. "
            "The quality is subjective, so the output should always be a draft that the product owner accepts or edits. <b>Our pick:</b> a custom agent, but low priority."),
          P("Image generation", "h2"),
          P("Any image model can be called from a custom agent, and Microsoft 365 Copilot has one built in. Self-hosted open models need their own GPU capacity for images, so option G covers it only "
            "partly. For technical diagrams we recommend text-based tools such as Mermaid rather than an image model. <b>Our pick:</b> an image model for illustrations only."),
          P("Data residency, cost control and evaluating the model", "h2"),
          P("Three concerns cut across every function. <b>EU data residency</b> is simple with Azure OpenAI in the EU Data Zone or with self-hosted models, partial with most products and not available "
            "in GitLab Duo. <b>Cost control and audit</b> are strong where we own the backend, because every run is recorded with user, model, tokens and cost, and patchy in products that bill in credits. "
            "<b>Evaluating the model ourselves</b> means running our own set of real pull requests against it and comparing results; that is possible whenever we choose the model and impossible when "
            "the vendor does."),
          KeepTogether([P("Covered or not covered, at a glance", "h2"),
          P("The matrix puts the same functions against the seven options.", "body"),
          Spacer(1, 4), coverage_matrix()]), Spacer(1, 10),
          P("The pattern is clear. Products are strong where their vendor has invested, review and documentation, and thin where our own systems are involved: logs, databases, Teams and the fixed test loop. "
            "Options F and G cover everything because we build it, and option E covers the GitHub half at almost no cost, which is why it makes a good proof of concept.")]
    s.append(Spacer(1, 8))

    # ---------------------------------------------------------------- 04 proposals
    s += section(4, "Our proposal, category by category",
                 "For every decision we give one proposal for the MVP, one for the long term, the reasoning, and what we considered and set aside. The choices are consistent, "
                 "so what is built for the pilot is reused as the platform grows.")

    def cat(title: str, mvp: str, long_: str, why: str) -> list:
        return [KeepTogether([P(title, "h2"), two_cards(("MVP / PoC", mvp), ("Long term", long_)), Spacer(1, 4), P(why)])]

    s += [P("Entry points and connections", "h3")]
    s += cat("GitHub",
             "A workflow reacts to <b>/ia tests</b> and <b>/ia review</b> comments on a pull request and runs the agent in the job.",
             "Add an automatic trigger for critical paths only; keep the comment commands for everything else.",
             "Pull requests are where the value is and where it can be measured. Triggering on demand keeps cost proportional to real interest, while triggering on every pull request roughly doubles token cost "
             "and adds noise. We also avoid acting on content from forks, which a comment trigger limited to users with write access makes easy.")
    s += cat("Teams",
             "Not in the MVP.",
             "An Azure Bot (free, single-tenant) built with the Microsoft 365 Agents SDK and served by the same container. Reply at once with a progress message, then send the result as a proactive message.",
             "A bot in our own backend reuses every agent and keeps audit in one place. We map each Teams user to a GitHub user so the agent never exceeds that person's rights. Copilot Studio or a "
             "Microsoft 365 Copilot agent would be quicker to start but would split the logic and the audit across two systems.")
    s += cat("VS Code and Visual Studio",
             "Not in the MVP.",
             "A VS Code chat participant that sends the open file, selection and branch to the backend, streams the answer and offers accept-or-reject buttons. Optionally expose the agents as an MCP server.",
             "A chat participant is the least code for the most value, and an MCP server may remove the need to maintain an extension at all because any compatible client can use it. A Visual Studio "
             "extension is worth building only if many users are not on VS Code.")
    s += cat("The output marked \"????\" in the diagram",
             "Not in the MVP; results appear as pull-request comments on GitHub.",
             "A chat reply with markdown and file links, plus a <b>diff view</b> of the proposed tests or documentation that is applied only after explicit acceptance. Review findings can also appear in the Problems panel.",
             "Showing a diff keeps the human in control, which matches the rule that agents never change things without review. Writing straight to disk is faster to build and was set aside as unsafe.")
    s += [P("Backend and runtime", "h3")]
    s += cat("Language and framework",
             "Python with Microsoft Agent Framework, running inside the Actions job.",
             "Python with Agent Framework behind FastAPI, with one <b>/v1/run</b> endpoint used by every entry point. Choose .NET instead if the whole stack is Microsoft.",
             "Agent Framework gives graph workflows with explicit loops and typed messages, which is exactly the shape of the tests workflow. Python is the language of most test code and has the richest tooling. "
             "LangGraph and plain SDK calls were considered and set aside because they offer less structure for the loops.")
    s += cat("Hosting",
             "<b>GitHub Actions</b> runners. No server, no cost beyond the included minutes, secrets stay in GitHub.",
             "<b>Azure Container Apps</b>: one container that scales to zero or keeps one replica, with managed identity to Key Vault and the database and certificates included.",
             "Actions is the fastest way to prove value with no infrastructure. Container Apps is the natural home once Teams and Entra ID are involved, and it costs almost nothing at low use. "
             "Section 07 covers the alternatives in more depth.")
    s += cat("Running the generated tests",
             "In the repository's own GitHub Actions workflow, started on a branch.",
             "The same. The backend never executes customer code.",
             "The code runs where it already runs, with its dependencies and limits, in an isolated and disposable runner. A sandbox inside our backend would be more work and more risk for no benefit.")
    s += cat("State, audit and queue",
             "A JSON line per run, stored as an Actions artifact. No database.",
             "PostgreSQL for audit and state; an in-process queue first and a managed queue when more than about 50 jobs run at once.",
             "The audit record, with tokens and cost per run, is what lets us control spend and debug a bad answer. Keeping the queue behind a small interface means it can change later without touching the agents.")
    s += [P("Models and governance", "h3")]
    s += cat("Model provider and tiers",
             "Two tiers from one provider: GPT-5 and GPT-5 mini on Azure OpenAI if data must stay in the EU, otherwise Claude Sonnet 5.5 and Haiku 5.5.",
             "The same two tiers, chosen <b>per agent</b> by our evaluation set, with a fallback model from a second provider. Self-hosted models only for repositories that cannot leave the company.",
             "At this volume the model is a minor part of the cost, so quality should decide. We pin exact model versions and re-run the evaluations on every change. Section 08 has the detail.")
    s += cat("Identity and secrets",
             "A GitHub App with minimal permissions and no merge right; the model key in GitHub Actions secrets, scoped to the pilot repositories.",
             "Entra ID for Teams and VS Code users, managed identity to the model and the database, Key Vault for the App's private key, rotation, and a user mapping so the agent never exceeds the user's rights.",
             "Least privilege limits the damage of any mistake or leak. Personal access tokens were rejected because they are broad and tied to a person.")
    s += cat("Observability, evaluation and cost control",
             "An evaluation set of about 20 real pull requests, a per-run record of tokens and cost, a hard cap on rounds and tokens, and a budget alert at the provider.",
             "OpenTelemetry to Application Insights or Grafana, evaluations in CI on every prompt or model change, a cost dashboard by user, repository and agent, and a global kill switch.",
             "A runaway loop is the real cost risk, and a silent quality drop is the real quality risk. Caps and evaluations are worth more than any price negotiation.")
    s += cat("Autonomy and prompts",
             "Agents may comment and push test files to a new branch. Prompts are markdown files in the repository, changed by pull request.",
             "Add documentation and dependency pull requests and issue comments. A CI job runs the evaluation set and blocks a prompt change that lowers the score. Still never merge, deploy or delete.",
             "Guarantees are enforced in code, with path allow-lists, tools that simply do not exist and branch protection. Prompts are code: versioned, reviewed and tested.")
    s.append(Spacer(1, 8))

    # ---------------------------------------------------------------- 05 implementation plan
    s += section(5, "The implementation plan, step by step",
                 "Eight phases. Each says what to do and why, what you have at the end and how you know it is finished.")
    s += [P("Phases 0 to 3 are the MVP and take about five weeks for one engineer who knows Python and Git; two engineers shorten elapsed time by 30 to 40 percent, not by half. "
            "After a one-week pilot review, phases 4 to 7 build the long-term platform. Phase 8, production readiness, runs alongside from the second phase onward."),
          roadmap(), Spacer(1, 2),
          P("Figure 3. The build timeline. The teal bars are the MVP, the indigo bars the long term, and the coral bar is the go or no-go review.", "cap")]
    s += phase("Phase 0", "Decisions, accounts and budget", "2 to 3 days", "MVP",
               "Remove every waiting-for-permission blocker before building and fix how success will be measured.",
               [("Choose the model provider", "Azure OpenAI if data must stay in the EU, otherwise Anthropic or OpenAI direct. Access can take days to arrive, so ask first."),
                ("Create a GitHub App", "Give it only access to contents, pull requests, issues, checks and actions, and no administration or merge permission. A narrow identity limits the damage of a bug or a leaked key."),
                ("Install it on two or three pilot repositories", "Pick ones with existing tests and a stable pipeline. A small scope keeps cost and risk low and gives clean measurements."),
                ("Set a budget with alerts and store the keys in a secret manager", "Cost surprises are the most common way pilots get cancelled."),
                ("Collect about 20 real past pull requests with known outcomes", "This is the evaluation set used to compare models and prompts in every later phase.")],
               "A GitHub App installed on the pilot, keys in secrets, a budget with alerts and 20 evaluation cases in the repository.",
               "A test call to the model succeeds from an Actions job and the App can comment on a pilot pull request.")
    s += phase("Phase 1", "Skeleton: one agent, one model, audit", "1 week", "MVP",
               "A minimal runnable core that every later agent reuses: model access, a request format and a per-run audit record.",
               [("Create the repository layout", "Agents, workflows, tools, models, security, audit, prompts as markdown, evaluations and tests. A fixed layout lets a second engineer find things and a reviewer change a prompt without touching code."),
                ("Write a model factory", "It returns a chat client for the roles strong and fast from environment variables, so switching provider is configuration and a fallback model becomes easy."),
                ("Define one request format", "Agent name, source, reply target and input text. Every entry point can then send the same thing, so agents never depend on where a request came from."),
                ("Build the documentation agent first", "It is low risk, and it proves the loop of request, model and answer before any dangerous tool is added."),
                ("Write an audit record for every run", "User, agent, model, tokens in and out, cost, duration, result and links. Without it you cannot control cost or debug a bad answer.")],
               "A command-line run of the documentation agent that prints an answer and writes an audit line with its cost.",
               "Ten runs give sensible answers and the audit shows tokens and cost for each.")
    s += phase("Phase 2", "Tests workflow with GitHub as input and output", "2 weeks", "MVP",
               "Build the yellow box of Figure 1 end to end and trigger it from a pull request.",
               [("Create the six nodes", "Review code, generate tests, review tests, execute tests, review results and post comment. Two of them are plain code on purpose, because running tests and posting results must be deterministic."),
                ("Wire the graph with two loops", "Rejected tests go back to the generator, and tests that fail because the test is wrong go back too. The reviewers are what turn raw model output into trustworthy tests."),
                ("Cap the loops", "At most three generate-and-review rounds, two run-and-fix rounds and a token cap per run, for example 300,000. This stops runaway cost; when the cap is reached the workflow reports what is missing instead of continuing."),
                ("Execute the tests in Actions", "Dispatch a workflow in the repository and wait for its result. Customer code then runs in its normal CI in an isolated runner, never in our service."),
                ("Restrict writes", "Only to test paths and only to a new branch, with one summary comment. This enforces in code that agents cannot touch production code or protected branches."),
                ("Add the trigger", "An Actions workflow that reacts to a <b>/ia tests</b> comment from a user with write access. On-demand triggering keeps cost proportional to use and avoids running on untrusted fork content.")],
               "Commenting /ia tests on a pilot pull request produces a branch with tests and a summary comment.",
               "On 10 of the 20 evaluation cases, at least 7 produce passing tests and a reviewer finds at most 2 with trivial assertions.")
    s += phase("Phase 3", "Code review and documentation agents", "1 to 2 weeks", "MVP",
               "Add two more agents that reuse the same entry and output, and tune them for low noise.",
               [("Implement the code-review agent", "It works on the pull-request diff with the repository's style guides as context. It gives the team a first review in minutes and shows value without extra setup."),
                ("Post one review of at most ten comments", "Each tagged bug, security, maintainability or style. Too many comments get ignored, and a cap forces the agent to prioritise."),
                ("Track accepted against dismissed comments", "This is the main quality signal and decides whether to continue."),
                ("Open documentation as a separate pull request", "On merge to main, covering the changelog, README and API documents. A pull request keeps a human in the loop and never edits the main branch directly.")],
               "Review comments and documentation pull requests on the pilot repositories.",
               "At least 50 percent of review comments are accepted or resolved and documentation pull requests need under 10 minutes of editing.")
    s += phase("Phase 4", "Shared backend and Teams bot", "2 weeks", "LONG TERM",
               "Move from per-job runs to one always-available service and add the second entry point.",
               [("Package the agents as a container", "It exposes <b>/v1/run</b> and <b>/api/messages</b> and is deployed to Azure Container Apps. One place to authenticate, rate-limit, log and update replaces logic scattered across workflows."),
                ("Add PostgreSQL and verify webhook signatures", "Persistent audit survives restarts, and signature checks stop forged events."),
                ("Register an Azure Bot and publish the Teams app", "The bot is free and gives chat and channel access to every agent."),
                ("Reply instantly, then send the result later", "A progress message goes out at once and the result follows as a proactive message with an adaptive card, because Teams drops replies after about 15 seconds."),
                ("Map Teams users to GitHub users", "Check the user's permission on every request, so the agent never becomes a way around repository permissions."),
                ("Switch the GitHub workflow to call the backend", "Same behaviour, now with shared audit and no cold start.")],
               "A running service used from Teams and GitHub, with shared audit and cost data.",
               "A developer asks in Teams to review pull request 231 and receives the result with a link to the GitHub comment.")
    s += phase("Phase 5", "VS Code extension", "2 weeks", "LONG TERM",
               "Bring the agents into the editor and settle the output that the diagram leaves as \"????\".",
               [("Generate a chat-participant extension", "A chat participant is the least code for a native-feeling experience."),
                ("Sign in with the organisation's Microsoft account", "Use the editor's authentication API and send the token to the backend. It reuses company identity, with no separate credentials."),
                ("Send the open file, selection, branch and remote", "This gives the agent the context the developer is looking at."),
                ("Stream the answer and show proposed changes as a diff", "The user must accept the diff before anything is written, which defines the VS Code output and keeps writes explicit."),
                ("Distribute privately and evaluate an MCP server", "A private marketplace or an internal .vsix works. An MCP server might replace the extension entirely for compatible clients.")],
               "An extension where selecting a function and asking for tests shows a diff that can be accepted or discarded.",
               "Five pilot developers use it for a week and the acceptance rate of diffs is recorded.")
    s += phase("Phase 6", "Logs and database agents", "2 weeks", "LONG TERM",
               "Add the agents that touch sensitive data only after identity, masking and audit exist.",
               [("Connect the log source with a read-only service account", "Limit it to chosen environments, so an agent cannot read or change more than it needs."),
                ("Mask personal data and secrets before the model sees them", "Emails, tokens, account numbers, addresses and names are replaced first, which keeps them away from the provider."),
                ("Give the log agent aggregates and a sample", "Not raw logs. This cuts cost and exposure at once."),
                ("Give the database agent a read replica and a validator", "A read-only user, and every generated query passes a plain-code check: SELECT only, a table allow-list, a row limit and a time limit. The model proposes and code decides, so an injected instruction cannot write or exfiltrate."),
                ("Write tests that try forbidden actions", "They must always fail. This proves the guardrails and protects against regressions.")],
               "Log-analysis and database agents available in Teams, with masking and validators.",
               "The forbidden-action test suite passes in CI and a pilot incident is diagnosed correctly from logs.")
    s += phase("Phase 7", "Product owner and images", "1 week", "LONG TERM",
               "Add the lowest-return agents last.",
               [("Implement the product-owner agent", "Stories, acceptance criteria, open questions and duplicates, posted as a comment or a draft issue. It never creates final issues; the product owner decides."),
                ("Generate diagrams as text and render them", "Use an image model only for illustrations. Text diagrams are versionable and accurate, while image models invent boxes and arrows."),
                ("Validate quality with the product owner", "This is the most subjective agent, and trust must be earned before general use.")],
               "Both agents available behind the same API.",
               "At least half of the generated stories are accepted without substantial changes.")
    s += phase("Phase 8", "Production readiness", "2 weeks", "PARALLEL",
               "Make the platform operable, measurable and safe to open to more teams.",
               [("Run the evaluation set in CI", "On every prompt or model change, keeping the score history. This prevents silent quality drops."),
                ("Send telemetry and build a cost dashboard", "OpenTelemetry for the traces, and a dashboard by user, repository and agent that shows which agent is worth its cost."),
                ("Add a global kill switch and a per-user daily limit", "They let you stop everything in a minute."),
                ("Sign container images and require approval to deploy", "This protects the supply chain of the platform itself."),
                ("Write a short user guide and open a support channel", "Name an owner. Adoption depends on knowing what to ask and whom to tell about a bad result."),
                ("Plan for model retirement", "Pinned versions, a fallback model and a one-day swap procedure, because providers retire models every few months.")],
               "Dashboards, alerts, a runbook, the kill switch and a documented support path.",
               "A model swap and a full shutdown are both rehearsed successfully.")
    s.append(Spacer(1, 8))

    # ---------------------------------------------------------------- 06 costs
    s += section(6, "What it costs",
                 "Building is cheaper to run than any of the products and cheaper than it first looks, but the figures are estimates and the sensible thing is to measure them in the pilot.")
    s += [range_chart(), Spacer(1, 2),
          P("Figure 4. Monthly cost ranges. Commercial figures use vendor list prices from 10 November 2026; the consumption-based ones rest on usage assumptions that have not been measured.", "cap"),
          P("The custom platform sits at the low end of the chart. A five-developer pilot costs about 30 to 40 USD a month, a 20-developer team about 125 to 150 USD and a 60-developer department about 330 to 370 USD, "
            "which is roughly 6 to 7 USD per developer in every case. The products cost more because they charge per user or per credit: GitHub Copilot Business at 19 USD per seat plus agent sessions reaches "
            "630 to 1,005 USD for 20 developers, and GitLab Duo, billed in credits, reaches 1,323 to 3,554 USD. Self-hosted models are a fixed cost whatever the use, between 214 and 999 euros a month for the GPU."),
          stacked_chart(), Spacer(1, 2),
          P("Figure 5. Cost composition for the custom platform. Model tokens dominate as the team grows; the fixed infrastructure matters mostly for a small pilot.", "cap"),
          P("For a small pilot the fixed pieces, a container, a registry and telemetry, are most of the bill, which is why running inside GitHub Actions is so cheap. As the team grows, model tokens take over: "
            "they are about 45 percent of the cost at five developers and about half at sixty."),
          Spacer(1, 8)]
    # token share by flow (computed from the workload assumptions)
    flows = [("Tests workflow", 200, 49, 8.5, "S"), ("Pull-request review", 300, 12, 1.5, "S"), ("Documentation", 100, 25, 4, "S"),
             ("Product owner", 60, 10, 3, "S"), ("Log analysis", 300, 15, 1.5, "F"), ("Database access", 200, 6, 0.8, "F"),
             ("Images (prompt text)", 40, 2, 0.3, "F"), ("Routing and chat", 1200, 1.5, 0.2, "F")]
    price = {"S": (1.375, 11.0), "F": (0.275, 2.2)}
    costs = [(n, (r * i / 1000) * price[t][0] + (r * o / 1000) * price[t][1]) for n, r, i, o, t in flows]
    total = sum(c for _, c in costs)
    cols = {"Tests workflow": CORAL}
    share_rows = [(n, c, cols.get(n, INK), f"${c:,.1f}  ({c / total * 100:.0f}%)") for n, c in sorted(costs, key=lambda x: -x[1])]
    s += [P("Where the tokens go", "h2"),
          hbar_chart("Monthly token cost by flow, 20 developers, Azure GPT-5 and GPT-5 mini (USD)", share_rows, max(c for _, c in costs) * 1.05, label_w=140),
          Spacer(1, 2),
          P("Figure 6. Token cost by flow under the workload assumptions in the appendix. Image generation itself adds about 3 USD.", "cap"),
          P("The tests workflow is by far the biggest consumer: about 57 percent of all token spend, because every run reads the code, writes tests and then reads CI output, often more than once. This is why the loop "
            "caps matter so much, and why it is sensible to build and measure that workflow before anything else. Documentation and review are next; log analysis, database questions and routing together cost less than 5 USD."),
          P("Choosing a model set", "h2"),
          hbar_chart("Monthly token cost for 20 developers by model set (USD)",
                     [("Azure GPT-5 + GPT-5 mini (EU)", 57, TEAL, "$57"), ("OpenAI gpt-5 + gpt-5-mini", 52, MIST, "$52"), ("OpenAI gpt-6.1-sol + gpt-6-luna", 62, MIST, "$62"),
                      ("Anthropic Sonnet 5.5 + Haiku 5.5", 62, INDIGO, "$62"), ("Anthropic Opus 5.5 + Haiku 5.5", 122, INDIGO, "$122"),
                      ("One strong model for everything", 73, MIST, "$73")], 130, label_w=170),
          Spacer(1, 2),
          P("Figure 7. Token cost by model set. The sensible sets are within about ten dollars of each other; only moving to Opus 5.5 for everything doubles the bill.", "cap"),
          P("The model is a small part of the total, so the difference between sensible choices is tens of dollars a month. Quality on our own evaluation set should decide, not price.", "body"),
          P("What can make the bill grow", "h2"),
          hbar_chart("Monthly token cost for 20 developers by usage pattern (USD)",
                     [("As planned", 57, TEAL, "$57"), ("Review on every pull request (x2)", 115, INDIGO, "$115"), ("Heavy daily use (x3)", 170, INDIGO, "$170"),
                      ("A loop with no caps (x10 or more)", 570, CORAL, "$570 or more")], 600, label_w=180),
          Spacer(1, 2),
          P("Figure 8. Sensitivity of token cost to usage. The last bar is not a forecast; it shows what a missing cap can do.", "cap"),
          P("Usage, not the price list, is what moves the bill. Turning on automatic review for every pull request roughly doubles tokens, heavy daily use triples them, and an agent loop with no caps can multiply them "
            "tenfold without anyone noticing. Iteration caps, token caps, a daily limit per user, budget alerts at 50, 80 and 100 percent and a global kill switch are worth more than any price negotiation."),
          P("Is building worth it?", "h2"),
          P("Building costs about 12 weeks of one engineer. Against GitHub Copilot, the monthly saving at 20 developers is roughly 500 to 850 USD, which pays back in two to four years on money alone. The stronger reason to build is control: "
            "Teams, VS Code and GitHub from one backend, our own audit and data rules, and the ability to change model in a day. If the only need is pull-request review and test generation on GitHub for a small team, "
            "the licences win and the long-term step should be dropped."),
          Spacer(1, 8)]

    # ---------------------------------------------------------------- 07 hosting
    s += section(7, "Where to host it",
                 "The backend is one container that receives webhooks and messages, runs jobs that last minutes and stores audit data. It needs no GPU unless models are self-hosted, and very little CPU.")
    s += [hosting_map(), Spacer(1, 2),
          P("Figure 9. Hosting options by effort and typical monthly cost for about 20 developers. On-premise is not plotted because it uses hardware that already exists.", "cap"),
          P("<b>Azure Container Apps</b> is the natural home for this platform in a Microsoft environment. A single container scales to zero or keeps one replica, authenticates to Key Vault and the database with a managed identity, "
            "gets certificates for free and sits next to Azure Bot Service and Azure OpenAI. It costs from about 5 to 35 USD a month depending on whether it scales to zero. The one trade-off is the cold start of a few seconds after "
            "a quiet period, which can be removed by keeping one replica."),
          P("<b>GitHub Actions as the backend</b> is the cheapest way to start and the right home for the MVP. There is no server, secrets stay in GitHub and the code and the tests are already there. It cannot serve Teams or VS Code, "
            "because there is no endpoint to call, each run starts cold and there is no shared state, so it is a stepping stone and not the destination."),
          P("<b>Azure Functions</b> is excellent as a front door for webhooks, since it can accept an event, check its signature, queue it and answer in milliseconds, but its time limits make long workflows awkward. "
            "<b>AWS App Runner or Fargate</b> and <b>Google Cloud Run</b> are the equivalents for companies that live in those clouds; both work well, and Teams still needs a free Azure Bot registration."),
          P("A <b>VPS with Docker Compose</b>, for example a small Hetzner server in the EU at 5 to 15 euros a month, is the cheapest long-lived option and a fine pilot host. In exchange you patch the machine, take database "
            "backups and watch that it stays up. <b>Kubernetes</b> makes sense only when a cluster and a team to run it already exist; a new cluster costs more than the whole rest of the platform. <b>On-premise</b> is the choice when "
            "code cannot leave the company, usually combined with self-hosted models and self-hosted runners, with the catch that Teams and GitHub.com need a way to reach the service from outside."),
          P("Our proposal", "h2")]
    s += bullets(["<b>MVP or proof of concept:</b> GitHub Actions as the backend.",
                  "<b>Microsoft environment, long term:</b> Azure Container Apps.",
                  "<b>Cheapest pilot with EU data:</b> a VPS with Docker Compose, moving to a managed service later.",
                  "<b>Company on AWS or Google Cloud:</b> App Runner or Fargate, or Cloud Run, with a separate Azure Bot for Teams.",
                  "<b>A Kubernetes platform already exists:</b> one more deployment in that cluster.",
                  "<b>Code must not leave the company:</b> on-premise with self-hosted models and self-hosted runners."])
    s += [P("To keep a move between these cheap, keep everything in one container configured by environment variables, hide cloud SDK calls behind small interfaces, use plain PostgreSQL and put the job queue behind "
            "an interface. Changing hosting then takes about a day."),
          Spacer(1, 8)]

    # ---------------------------------------------------------------- 08 models
    s += section(8, "Which models to use",
                 "Choose from our own evaluation, not from reputation. A cheap model that fails half the time and forces a retry can cost more than a strong one that gets it right.")
    s += [P("Agents fall into two groups. <b>Strong-tier</b> work needs careful reasoning and fluent writing: reviewing code, generating tests, writing documentation and refining product ideas. "
            "<b>Light-tier</b> work is classification and summarising: routing a request, grouping log errors, reading a CI result and writing simple SQL. Using a strong model for the first group and a light model "
            "for the second cuts token cost by 30 to 60 percent with no visible loss in quality. Images use a dedicated image model, at roughly 0.04 to 0.17 USD per image."),
          P("Six profiles are worth considering. <b>Profile A</b> keeps everything on Azure with GPT-5 and GPT-5 mini, which suits teams whose data must stay in the EU and who want one invoice. <b>Profile B</b> pairs Claude "
            "Sonnet 5.5 with Claude Haiku 5.5 and suits teams with no EU residency requirement who put code quality first. <b>Profile C</b> uses Claude Opus 5.5 for tests and review and Haiku 5.5 for the rest, for when the "
            "budget is relaxed and the evaluations justify it. <b>Profile D</b> pairs gpt-6.1-sol with gpt-6-luna for the lowest cost. <b>Profile E</b> picks the best model for each agent from the evaluation scores, and "
            "<b>Profile F</b> runs open-weight models, gpt-oss-120b and gpt-oss-20b, on our own GPU for code that cannot leave the company."),
          callout("Our proposal",
                  "<b>MVP:</b> profile A if data must stay in the EU, otherwise profile B. <b>Long term:</b> profile E, deciding per agent from evaluation scores, with a fallback model from the other provider. "
                  "Profile F only for repositories that cannot leave the company, as a per-repository routing choice and not a second platform.", "teal"),
          P("How to decide", "h2"),
          P("Run the 20 evaluation cases through each candidate, three times each because answers vary. Score tests by whether they compile, pass, add coverage and catch deliberately broken code. Score reviews by "
            "how many known bugs they find and how many comments are noise. Score documentation by whether its code examples run and its links work. Score log analysis by whether the root cause is found on cases with "
            "a known answer, and database questions by whether the query returns the same rows as a hand-written one. Then compute the <b>cost per solved case</b> and repeat whenever a model or an important prompt changes."),
          P("Keeping the bill down", "h2"),
          P("The biggest levers are, in order: using the light tier wherever it is good enough, <b>prompt caching</b> so the fixed instructions and context cost about a tenth after the first call, "
            "trimming the context to the diff and the functions around it instead of whole files, and batch APIs, which give roughly half price for work that can wait, such as nightly documentation. "
            "Pin the exact model version, and keep a fallback from another provider, because every provider retires models every few months and an outage must not stop the platform."),
          P("Two cautions apply whatever the provider. Confirm in the contract that API data is not used for training, which is normal for business API terms and Azure but not for consumer services. "
            "And use a low temperature for code, so that our own test suites do not depend on one exact wording from the model."),
          Spacer(1, 8)]

    # ---------------------------------------------------------------- 09 risks
    s += section(9, "Risks and how we contain them",
                 "The risks that matter most are about trust and data, not technology. The map shows where each one sits.")
    s += [risk_matrix(), Spacer(1, 2),
          P("Figure 10. Risk map. The top-right cell holds the risks to design against first.", "cap"),
          P("The two risks in the most dangerous corner are the ones that decide whether the platform is used at all. A <b>noisy agent</b> is ignored for good after a few bad comments, so we cap review comments at ten a pull request, "
            "measure how many are accepted, and tune before expanding. <b>Tests that give false confidence</b> are worse than no tests: they pass because they copy what the code does, not what it should do. "
            "The generator therefore does not see the implementation, a separate agent reviews the tests, a human reviews the result, and we track how many deliberately broken versions of the code the tests catch."),
          P("The next group is about safety. <b>Prompt injection</b> means that text in a pull request, an issue, a log line or a database row tries to give the agent orders. The defence is to treat all of it as data, "
            "give agents that read untrusted content no dangerous tools, check every write in code and keep secrets away from pull requests from forks. <b>Secrets or personal data reaching the model</b> are handled by masking "
            "before every call, scanning for secrets and excluding files such as .env, and by choosing an EU data zone or self-hosted models when the rules demand it. The <b>database agent</b> is contained by a read replica, "
            "a read-only user and a validator that accepts only safe SELECT statements, and it starts on a test database."),
          guardrail_layers(), Spacer(1, 2),
          P("Figure 11. The layers that sit between a request and any action. No single one is relied on alone.", "cap"),
          P("The remaining risks are slower. <b>Runaway cost</b> is stopped by caps, budgets and the kill switch. <b>A model being retired or a provider going down</b> is covered by a provider-neutral model layer, pinned versions and a "
            "fallback model. <b>Vendors shipping an integrated product</b> is likely within one to two years, so we keep agents small and decoupled and repeat the build-versus-buy comparison every six months. "
            "<b>A key person leaving</b> is covered by keeping prompts and workflows in the repository, naming two maintainers and writing a runbook."),
          Spacer(1, 8)]

    # ---------------------------------------------------------------- 10 conclusion
    s += section(10, "Conclusion: the MVP and the long term",
                 "The decision splits cleanly by time. A proof of concept should answer one question cheaply; a long-term platform has to answer a different one.")
    s += [P("The proof of concept asks: <i>do our developers keep and use what the agents produce?</i> The long-term platform asks: <i>can we serve three entry points and several agents safely, at a predictable "
            "cost, with data and workflow under our control?</i> Different options fit each question, and the first can pay for the second."),
          decision_flow(), Spacer(1, 2),
          P("Figure 12. The decision path. The MVP is cheap enough to try, and its results decide whether to build further, fix, or buy.", "cap"),
          KeepTogether([P("For the MVP or proof of concept: Option E", "h2"),
          callout("Recommendation",
                  "Run the tests-generator and code-review workflows with Microsoft Agent Framework in Python inside GitHub Actions, triggered by <b>/ia tests</b> and <b>/ia review</b> comments on pull requests, "
                  "on two or three pilot repositories, with one strong and one light model.", "teal")]),
          Spacer(1, 6),
          P("This option needs no hosting, no bot registration and no extension. The secrets stay in GitHub, and the tests already run where the code runs. It exercises the part of the architecture that carries most of the value, "
            "the workflow with its review loops, and it is the part most likely to go wrong, so it is the right thing to learn about first. It covers phases 0 to 3: the six-step workflow, a code-review agent, a GitHub App with "
            "minimal permissions and no merge right, an evaluation set of about 20 real pull requests and a per-run cost record. It leaves out Teams, VS Code, the log, database and product-owner agents, and any shared backend."),
          P("It takes about four to six weeks for one engineer and costs roughly 15 to 40 USD a month for five developers, almost all of it model tokens. GitHub Copilot would be live in days, but costs 630 to 1,005 USD a month "
            "for 20 developers and cannot reproduce the fixed test loop or the later Teams, log and database agents. It is a worthwhile control: run it on the same pilot pull requests and compare."),
          P("Success is judged on five numbers after the pilot.", "body")]
    s += bullets(["<b>More than 50 percent</b> of review comments accepted or resolved.",
                  "<b>More than 70 percent</b> of generated tests still in the repository after 30 days.",
                  "<b>Under 0.50 USD</b> of cost per pull request served.",
                  "<b>No security incidents</b>: no action outside policy.",
                  "<b>Above 7 out of 10</b> in a one-question monthly satisfaction survey."])
    s += [P("If acceptance falls below 30 percent or kept tests below 50 percent, the problem is prompts and use cases, not the model. Fix those before paying for a larger model or building infrastructure.")]
    s.append(Spacer(1, 8))
    s += [P("For the long term: Option F, with Option G only where data rules require it", "h2"),
          callout("Recommendation",
                  "Build the architecture of Figure 1 as a single container on <b>Azure Container Apps</b> with PostgreSQL for audit and state, two model tiers behind a provider-neutral layer, and Teams and VS Code added as entry points. "
                  "Bring in agents in phases, from the lowest to the highest risk.", "indigo"),
          Spacer(1, 6),
          P("It is the only option that covers all three entry points and every agent in the diagram, keeps the fixed test loop enforceable in code and lets us run our own evaluations on whichever model we use. "
            "At about 125 to 150 USD a month for 20 developers it is also the cheapest of the capable options once the build effort is paid."),
          P("The order of work is phases 4 to 8 of the plan. First the shared backend with audit and cost caps, then the Teams bot, then the VS Code chat participant with an accept-or-reject diff. Only after masking, identity and "
            "the forbidden-action test suite exist do the log and database agents arrive, and the product-owner and image agents come last. For models, start with GPT-5 and GPT-5 mini in the EU Data Zone if residency matters, or "
            "Sonnet 5.5 and Haiku 5.5 if it does not, and let the evaluation set decide for each agent. Self-hosted models are kept for repositories that cannot leave the company. About 12 weeks of work in total, then roughly one "
            "day a week of maintenance; naming a second maintainer from the start removes the key-person risk."),
          P("When not to build", "h2"),
          P("If the only need is pull-request review and test generation on GitHub for a small team, buy GitHub Copilot and drop the long-term step. The pilot will show which case we are in: if the review comments and tests "
            "meet the thresholds and the team also asks for Teams, logs or data questions, build; if the thresholds are met and the team asks for nothing else, the licence is cheaper than the engineering."),
          P("Decision calendar", "h2")]
    s += bullets(["<b>Weeks 0 to 5:</b> build and run the MVP on two or three repositories, and run GitHub Copilot on the same pull requests as a control.",
                  "<b>Week 6:</b> go or no-go review against the five thresholds. If met, build the shared backend; if not, fix prompts or buy a product.",
                  "<b>Weeks 7 to 13:</b> shared backend and Teams, then the VS Code extension.",
                  "<b>Afterwards:</b> the sensitive-data agents, only after the security test suite passes, and a repeat of the build-versus-buy comparison every six months, because vendors ship in this area quickly."])
    s.append(Spacer(1, 8))

    # ---------------------------------------------------------------- 11 appendix
    s += section(11, "Appendix: assumptions and sources")
    s += [P("Workload assumed for 20 developers each month", "h2"),
          P("The cost figures in this document rest on the workload below. These are our own estimates, to be replaced by measurements from the pilot."),
          ]
    rows = [["Flow", "Runs", "Input tokens per run", "Output tokens per run", "Tier"]] + [
        [n, f"{r:,}", f"{int(i * 1000):,}", f"{int(o * 1000):,}", "Strong" if t == "S" else "Light"] for n, r, i, o, t in flows]
    data = [[Paragraph(c.upper() if k == 0 else c, S["smallb"] if k == 0 else S["small"]) for c in row] for k, row in enumerate(rows)]
    t = Table(data, colWidths=[62 * mm, 22 * mm, 36 * mm, 36 * mm, CW - 156 * mm])
    t.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, 0), 1.2, INK), ("LINEBELOW", (0, 1), (-1, -1), 0.4, STONE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                           ("LEFTPADDING", (0, 0), (0, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
    s += [t, Spacer(1, 6),
          P("Together that is about 16.5 million input and 2.7 million output tokens on the strong tier, and 7.6 million input and 0.9 million output on the light tier, each month. Prompt caching is not applied, "
            "so real token cost should be lower. Price sets: Azure OpenAI in the EU Data Zone charges 1.375 USD per million input tokens and 11 USD per million output tokens for GPT-5, and 0.275 and 2.20 USD for GPT-5 mini. "
            "OpenAI direct lists gpt-6.1-sol at 2 and 10 USD and gpt-6-luna at 0.10 and 0.50 USD. Anthropic lists Opus 5.5 at 4 and 20 USD, Sonnet 5.5 at 2 and 10 USD and Haiku 5.5 at 0.10 and 0.50 USD."),
          P("Limits of this document", "h2")]
    s += bullets(["No option was tested in a production tenant, cloud subscription or GitHub organisation.",
                  "Consumption-based costs for Copilot Studio, GitHub Copilot agent sessions and GitLab credits depend on usage assumptions that have not been measured.",
                  "Prices were taken from vendor pages on 10 November 2026 and change often; verify them before committing a budget.",
                  "Infrastructure figures are public list prices for pay-as-you-go use and vary by region, agreement and currency.",
                  "Time estimates assume one engineer who already knows Python and Git."])
    s += [P("Sources", "h2")]
    s += bullets(["Project repository: <i>docs/plataforma</i> (implementation guide, costs, hosting, models, use cases, security) and <i>docs/ALTERNATIVAS.md</i> (the commercial options).",
                  "Pricing pages for Azure OpenAI, Azure Container Apps, Azure Bot Service and Key Vault (azure.microsoft.com).",
                  "OpenAI API pricing (developers.openai.com) and Anthropic pricing (platform.claude.com).",
                  "Pricing pages for GitHub Copilot, Copilot Studio, Microsoft 365 Copilot and GitLab Duo.",
                  "Hetzner GPU server pricing, for the self-hosted estimates.",
                  "Microsoft Agent Framework documentation and repository (github.com/microsoft/agent-framework)."])
    doc.build(s)
    print(f"written {OUT}")


if __name__ == "__main__":
    build()

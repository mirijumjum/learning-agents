"""Builds Agent-Platform-Alternatives.pdf (English, official-style report).

Usage:  python build_pdf.py [output.pdf]
Needs:  pip install reportlab
Figures come from docs/plataforma/02-costes.md and docs/ALTERNATIVAS.md (prices checked 10 Nov 2026).
"""

from __future__ import annotations

import sys
from pathlib import Path

from reportlab.graphics.shapes import Drawing, Line, Rect, String
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    KeepTogether,
    NextPageTemplate,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("Agent-Platform-Alternatives.pdf")

FONTS = Path("C:/Windows/Fonts")
pdfmetrics.registerFont(TTFont("Body", str(FONTS / "arial.ttf")))
pdfmetrics.registerFont(TTFont("Body-Bold", str(FONTS / "arialbd.ttf")))
pdfmetrics.registerFont(TTFont("Body-Italic", str(FONTS / "ariali.ttf")))
pdfmetrics.registerFont(TTFont("Body-BoldItalic", str(FONTS / "arialbi.ttf")))
pdfmetrics.registerFontFamily("Body", normal="Body", bold="Body-Bold", italic="Body-Italic", boldItalic="Body-BoldItalic")

NAVY = colors.HexColor("#14284B")
BLUE = colors.HexColor("#2F6FDE")
LIGHT = colors.HexColor("#EAF1FD")
GREEN = colors.HexColor("#1E8E5A")
GREEN_L = colors.HexColor("#E6F5EC")
AMBER = colors.HexColor("#B7791F")
AMBER_L = colors.HexColor("#FFF4DB")
RED = colors.HexColor("#C0392B")
GREY = colors.HexColor("#5B6573")
RULE = colors.HexColor("#D5DBE5")

W, H = A4
M = 20 * mm

S = {
    "body": ParagraphStyle("body", fontName="Body", fontSize=9.6, leading=14, textColor=colors.HexColor("#1F2937"), spaceAfter=6, alignment=TA_LEFT),
    "h1": ParagraphStyle("h1", fontName="Body-Bold", fontSize=18, leading=22, textColor=NAVY, spaceBefore=4, spaceAfter=8),
    "h2": ParagraphStyle("h2", fontName="Body-Bold", fontSize=12.5, leading=16, textColor=BLUE, spaceBefore=10, spaceAfter=4),
    "h3": ParagraphStyle("h3", fontName="Body-Bold", fontSize=10.3, leading=14, textColor=NAVY, spaceBefore=6, spaceAfter=2),
    "bullet": ParagraphStyle("bullet", fontName="Body", fontSize=9.6, leading=14, leftIndent=12, bulletIndent=2, spaceAfter=2, textColor=colors.HexColor("#1F2937")),
    "cell": ParagraphStyle("cell", fontName="Body", fontSize=8.2, leading=10.6, textColor=colors.HexColor("#1F2937")),
    "cellb": ParagraphStyle("cellb", fontName="Body-Bold", fontSize=8.2, leading=10.6, textColor=colors.HexColor("#1F2937")),
    "cellh": ParagraphStyle("cellh", fontName="Body-Bold", fontSize=8.2, leading=10.6, textColor=colors.white),
    "note": ParagraphStyle("note", fontName="Body-Italic", fontSize=8.2, leading=11, textColor=GREY, spaceAfter=6),
    "callout": ParagraphStyle("callout", fontName="Body", fontSize=9.6, leading=14, textColor=colors.HexColor("#1F2937")),
    "toc": ParagraphStyle("toc", fontName="Body", fontSize=10.5, leading=19, textColor=NAVY),
    "cover_t": ParagraphStyle("cover_t", fontName="Body-Bold", fontSize=30, leading=36, textColor=colors.white),
    "cover_s": ParagraphStyle("cover_s", fontName="Body", fontSize=13, leading=19, textColor=colors.HexColor("#CFE0FF")),
    "cover_m": ParagraphStyle("cover_m", fontName="Body", fontSize=9.5, leading=14, textColor=colors.HexColor("#CFE0FF")),
}


def P(text: str, style: str = "body") -> Paragraph:
    return Paragraph(text, S[style])


def bullets(items: list[str]) -> list[Paragraph]:
    return [Paragraph(t, S["bullet"], bulletText="•") for t in items]


def table(rows: list[list[str]], widths: list[float], bold_first: bool = True, zebra: bool = True) -> Table:
    data = []
    for i, row in enumerate(rows):
        if i == 0:
            data.append([Paragraph(c, S["cellh"]) for c in row])
        else:
            data.append([Paragraph(c, S["cellb"] if (bold_first and j == 0) else S["cell"]) for j, c in enumerate(row)])
    t = Table(data, colWidths=[w * mm for w in widths], repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
    ]
    if zebra:
        for r in range(2, len(rows), 2):
            style.append(("BACKGROUND", (0, r), (-1, r), colors.HexColor("#F6F8FB")))
    t.setStyle(TableStyle(style))
    return t


def callout(title: str, body: str, tone: str = "blue") -> Table:
    bg, bar = {"blue": (LIGHT, BLUE), "green": (GREEN_L, GREEN), "amber": (AMBER_L, AMBER)}[tone]
    inner = [Paragraph(f"<b>{title}</b>", S["callout"]), Spacer(1, 2), Paragraph(body, S["callout"])]
    t = Table([[inner]], colWidths=[W - 2 * M])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("LINEBEFORE", (0, 0), (0, -1), 3, bar),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    return t


# ---------------------------------------------------------------- diagrams

def architecture_diagram() -> Drawing:
    w, h = W - 2 * M, 300
    d = Drawing(w, h)

    def box(x, y, bw, bh, fill, stroke, label, size=8.2, bold=False, color=colors.HexColor("#1F2937")):
        d.add(Rect(x, y, bw, bh, rx=4, ry=4, fillColor=fill, strokeColor=stroke, strokeWidth=0.9))
        lines = label.split("\n")
        ty = y + bh / 2 + (len(lines) - 1) * 5 - 3
        for ln in lines:
            d.add(String(x + bw / 2, ty, ln, fontName="Body-Bold" if bold else "Body", fontSize=size, fillColor=color, textAnchor="middle"))
            ty -= 10

    def arrow(x1, y1, x2, y2):
        d.add(Line(x1, y1, x2, y2, strokeColor=GREY, strokeWidth=1))
        d.add(Line(x2, y2, x2 - 3, y2 + 4 if y2 < y1 else y2 - 4, strokeColor=GREY, strokeWidth=1))
        d.add(Line(x2, y2, x2 + 3, y2 + 4 if y2 < y1 else y2 - 4, strokeColor=GREY, strokeWidth=1))

    top = h - 6
    cw = (w - 2 * 8) / 3
    ents = [("VS Code / Visual Studio", "Extension"), ("Microsoft Teams", "Bot"), ("GitHub", "Actions")]
    for i, (a, b) in enumerate(ents):
        x = i * (cw + 8)
        box(x, top - 34, cw, 34, GREEN_L, GREEN, f"{a}\n{b}", bold=False)
        arrow(x + cw / 2, top - 34, x + cw / 2, top - 52)
    d.add(String(0, top + 2, "ENTRY POINTS", fontName="Body-Bold", fontSize=7, fillColor=GREY))

    by = top - 52 - 168
    d.add(Rect(0, by, w, 168, rx=5, ry=5, fillColor=colors.HexColor("#F2F6FD"), strokeColor=BLUE, strokeWidth=1))
    d.add(String(8, by + 155, "SHARED BACKEND  (one container, one API: authentication, queue, audit)", fontName="Body-Bold", fontSize=7.5, fillColor=BLUE))
    d.add(Rect(8, by + 8, w - 130, 138, rx=4, ry=4, fillColor=colors.white, strokeColor=NAVY, strokeWidth=0.8))
    d.add(String(14, by + 133, "Microsoft Agent Framework", fontName="Body-Bold", fontSize=8, fillColor=NAVY))
    # workflow
    d.add(Rect(14, by + 14, w - 270, 112 - 12, rx=3, ry=3, fillColor=colors.HexColor("#FFFBE0"), strokeColor=colors.HexColor("#8A7A1F"), strokeWidth=0.7, strokeDashArray=[3, 2]))
    d.add(String(20, by + 105, "Tests-generator workflow", fontName="Body-Bold", fontSize=7.3, fillColor=colors.HexColor("#6B5E12")))
    nodes = ["Review\ncode", "Generate\ntests", "Review\ntests", "Execute\n(Actions)", "Review\nresults", "Comment\non PR"]
    nw, nh = 46, 26
    gap = ((w - 270) - 12 - 3 * nw) / 2
    pos = []
    for i, n in enumerate(nodes):
        col, row = i % 3, i // 3
        x = 20 + col * (nw + gap)
        y = by + 62 - row * 40
        pos.append((x, y))
        fill = colors.HexColor("#DCE8FB") if i not in (3, 5) else colors.white
        box(x, y, nw, nh, fill, BLUE if i not in (3, 5) else NAVY, n, size=6.6)
    for a, b in [(0, 1), (1, 2)]:
        arrow_x1 = pos[a][0] + nw
        d.add(Line(arrow_x1, pos[a][1] + nh / 2, pos[b][0], pos[b][1] + nh / 2, strokeColor=GREY, strokeWidth=0.9))
    d.add(Line(pos[2][0] + nw / 2, pos[2][1], pos[2][0] + nw / 2, pos[3][1] + nh + 6, strokeColor=GREY, strokeWidth=0.9))
    d.add(Line(pos[2][0] + nw / 2, pos[3][1] + nh + 6, pos[3][0] + nw / 2, pos[3][1] + nh + 6, strokeColor=GREY, strokeWidth=0.9))
    d.add(Line(pos[3][0] + nw / 2, pos[3][1] + nh + 6, pos[3][0] + nw / 2, pos[3][1] + nh, strokeColor=GREY, strokeWidth=0.9))
    for a, b in [(3, 4), (4, 5)]:
        d.add(Line(pos[a][0] + nw, pos[a][1] + nh / 2, pos[b][0], pos[b][1] + nh / 2, strokeColor=GREY, strokeWidth=0.9))
    d.add(String(20 + 2 * (nw + gap) - 6, by + 94, "loop (max 3)", fontName="Body-Italic", fontSize=6.3, fillColor=GREY))
    # side agents
    sx = w - 255
    ag = ["Documentation", "Log analysis", "Database access", "Product owner", "Image generation"]
    d.add(String(sx + 4, by + 133, "Other agents", fontName="Body-Bold", fontSize=7.3, fillColor=NAVY))
    for i, a in enumerate(ag):
        box(sx, by + 22 + (4 - i) * 20 - 6, 100, 17, colors.HexColor("#DCE8FB"), BLUE, a, size=6.8)
    # model
    mx = w - 114
    box(mx, by + 50, 106, 52, colors.white, NAVY, "Models\nOpenAI · Anthropic\nopen-weight", size=7.4, bold=False)
    d.add(Line(w - 122, by + 76, mx, by + 76, strokeColor=GREY, strokeWidth=1))

    oy = by - 52
    for i, lab in enumerate(["VS Code\nchat · diff · problems", "Teams\nchat and cards", "GitHub\ncommits · PR comments\nissues · new PRs"]):
        x = i * (cw + 8)
        arrow(x + cw / 2, by, x + cw / 2, by - 18)
        box(x, oy, cw, 34, colors.HexColor("#FDECEA"), RED, lab, size=7.6)
    d.add(String(0, oy - 11, "OUTPUTS", fontName="Body-Bold", fontSize=7, fillColor=GREY))
    return d


def cost_chart() -> Drawing:
    rows = [
        ("Proof of concept (Actions only, 5 devs)", 15, 40, GREEN),
        ("Custom platform, Azure (20 devs)", 125, 150, GREEN),
        ("Custom platform, direct API + VPS (20 devs)", 70, 100, GREEN),
        ("Copilot Studio (20 devs)", 125, 246, BLUE),
        ("M365 Copilot with licences (20 devs)", 370, 610, BLUE),
        ("GitHub Copilot Business + agent (20 devs)", 630, 1005, BLUE),
        ("Self-hosted models, GPU rental (20 devs)", 233, 1085, AMBER),
        ("GitLab Duo (20 devs)", 1323, 3554, RED),
    ]
    w = W - 2 * M
    rh = 17
    h = len(rows) * rh + 34
    d = Drawing(w, h)
    left, right, axis_max = 175, w - 10, 1200.0
    scale = (right - left) / axis_max
    for v in (0, 300, 600, 900, 1200):
        x = left + v * scale
        d.add(Line(x, 14, x, h - 18, strokeColor=RULE, strokeWidth=0.5))
        d.add(String(x, 4, f"${v:,}", fontName="Body", fontSize=6.5, fillColor=GREY, textAnchor="middle"))
    for i, (name, lo, hi, col) in enumerate(rows):
        y = h - 22 - (i + 1) * rh + 4
        d.add(String(left - 6, y + 3, name, fontName="Body", fontSize=7.2, fillColor=colors.HexColor("#1F2937"), textAnchor="end"))
        x_lo, x_hi = left + min(lo, axis_max) * scale, left + min(hi, axis_max) * scale
        d.add(Rect(left, y, max(x_hi - left, 1), 9, fillColor=colors.Color(col.red, col.green, col.blue, alpha=0.28), strokeColor=None))
        d.add(Rect(left, y, max(x_lo - left, 1), 9, fillColor=col, strokeColor=None))
        label = f"${lo:,}–{hi:,}" + ("  (off scale)" if hi > axis_max else "")
        if hi > axis_max:
            d.add(String(left + 6, y + 2, label, fontName="Body-Bold", fontSize=6.5, fillColor=colors.white))
        else:
            d.add(String(x_hi + 4, y + 1.5, label, fontName="Body", fontSize=6.5, fillColor=GREY))
    d.add(String(0, h - 8, "Estimated monthly cost, USD (solid = low estimate, light = high estimate)", fontName="Body-Bold", fontSize=7.5, fillColor=NAVY))
    return d


# ---------------------------------------------------------------- page chrome

def cover(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(NAVY)
    canvas.rect(0, 0, W, H, stroke=0, fill=1)
    canvas.setFillColor(BLUE)
    canvas.rect(0, H - 14 * mm, W, 14 * mm, stroke=0, fill=1)
    canvas.rect(M, 42 * mm, 24 * mm, 1.2 * mm, stroke=0, fill=1)
    canvas.restoreState()


def chrome(canvas, doc):
    canvas.saveState()
    canvas.setStrokeColor(RULE)
    canvas.line(M, H - 14 * mm, W - M, H - 14 * mm)
    canvas.setFont("Body", 7.5)
    canvas.setFillColor(GREY)
    canvas.drawString(M, H - 11 * mm, "Agent Platform for Code, Tests and Documentation: Options and Recommendation")
    canvas.drawRightString(W - M, H - 11 * mm, "Version 1.0 · 30 November 2026")
    canvas.line(M, 14 * mm, W - M, 14 * mm)
    canvas.drawString(M, 9 * mm, "Planning document. Estimates, not measurements. Verify prices before committing a budget.")
    canvas.drawRightString(W - M, 9 * mm, f"Page {doc.page}")
    canvas.restoreState()


# ---------------------------------------------------------------- content

def build() -> None:
    doc = BaseDocTemplate(
        str(OUT), pagesize=A4, leftMargin=M, rightMargin=M, topMargin=22 * mm, bottomMargin=20 * mm,
        title="Agent Platform for Code, Tests and Documentation: Options and Recommendation",
        author="Engineering Platform Team", subject="Architecture options, costs and recommendation",
    )
    frame = Frame(M, 20 * mm, W - 2 * M, H - 42 * mm, id="f", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    cover_frame = Frame(M, 45 * mm, W - 2 * M, H - 110 * mm, id="c", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([
        PageTemplate(id="cover", frames=[cover_frame], onPage=cover),
        PageTemplate(id="body", frames=[frame], onPage=chrome),
    ])
    s: list = []

    # Cover
    s += [Spacer(1, 40 * mm), P("Agent Platform for Code, Tests and Documentation", "cover_t"), Spacer(1, 8),
          P("Options, costs and recommendation for a Microsoft Agent Framework platform reachable from VS Code, Teams and GitHub", "cover_s"),
          Spacer(1, 70 * mm),
          P("Version 1.0 · 30 November 2026<br/>Status: for decision. Planning document; nothing described here has been tested in a production tenant, subscription or GitHub organisation.", "cover_m"),
          NextPageTemplate("body"), PageBreak()]

    # Contents
    s += [P("Contents", "h1")]
    for n, t in enumerate(["Executive summary", "Scope and target architecture", "The options compared", "Cost comparison",
                           "Hosting alternatives", "Model alternatives", "Risks and mitigations",
                           "Conclusion and recommendation", "Appendix: assumptions and sources"], 1):
        s.append(P(f"<b>{n}.</b>&nbsp;&nbsp;{t}", "toc"))
    s += [Spacer(1, 10),
          callout("How to read this document",
                  "Sections 1 and 8 are enough for a decision. Sections 2 to 7 hold the evidence. The full step-by-step implementation guide, "
                  "cost model and security notes are in <i>docs/plataforma</i> in the project repository (written in Spanish).")]
    s.append(PageBreak())

    # 1 Executive summary
    s += [P("1. Executive summary", "h1"),
          P("The goal is a shared platform of AI agents that reviews code, generates and runs tests, writes documentation and helps with logs, "
            "data questions and product refinement. Developers reach it from <b>VS Code or Visual Studio</b>, <b>Microsoft Teams</b> and "
            "<b>GitHub</b>. The platform returns results as chat replies, pull-request comments, commits, issues and new pull requests."),
          P("We compared <b>seven ways</b> to get there: four commercial products that need little or no code, and three variants of building "
            "the platform ourselves. No option wins on every axis."),
          table([
              ["", "Buy a product", "Build the platform"],
              ["Time to first value", "Days", "4 to 6 weeks (proof of concept), about 12 weeks (full platform)"],
              ["Monthly cost, 20 developers", "246 to 3,554 USD", "About 125 to 150 USD (Azure)"],
              ["Covers Teams, VS Code and GitHub", "Partially, one surface each", "Yes, one backend for all three"],
              ["Control of data and workflow", "Limited to the vendor's model", "Full"],
              ["Engineering effort", "Low", "High: about 12 person-weeks, then roughly 1 day a week"],
          ], [48, 55, 67]),
          Spacer(1, 8),
          callout("Recommendation in one paragraph",
                  "<b>For the MVP / proof of concept:</b> run the tests-and-review workflow with Microsoft Agent Framework <i>inside GitHub Actions</i>, "
                  "on two or three pilot repositories, with no backend of our own. About 4 to 6 weeks and under 40 USD a month. "
                  "<b>For the long term:</b> a shared backend on Azure Container Apps with two model tiers, then Teams and VS Code as extra entry "
                  "points, about 125 to 150 USD a month for 20 developers. Move from one to the other only if the proof of concept meets "
                  "the success criteria in section 8.", "green"),
          PageBreak()]

    # 2 Scope and architecture
    s += [P("2. Scope and target architecture", "h1"),
          P("The target architecture has three entry points, one shared backend and one or more models. Each entry point has its own connection "
            "layer; all of them call the same API, so an agent is written once and is available everywhere."),
          architecture_diagram(), Spacer(1, 6),
          P("Figure 1. Target architecture. Agents run inside the shared backend; tests execute in GitHub Actions, never in the backend.", "note"),
          P("What each part does", "h2"),
          table([
              ["Element", "Role", "Notes"],
              ["Entry points", "VS Code or Visual Studio extension, Teams bot, GitHub Actions workflows", "Thin adapters. No agent logic lives here"],
              ["Shared backend", "One container exposing one API; handles identity, queueing, audit and cost limits", "Python or .NET; both are supported by the framework"],
              ["Tests-generator workflow", "Review code, generate tests, review tests (loop), execute, review results, comment on the PR", "Loop capped at 3 rounds; the execution step is a tool, not an LLM"],
              ["Other agents", "Documentation, log analysis, database access, product owner, image generation", "Added in phases, from lowest to highest risk"],
              ["Models", "One strong and one light model, from OpenAI, Anthropic or open-weight sets", "Provider is configuration, not code"],
              ["Outputs", "Chat replies, diffs, PR comments, commits, issues and PRs", "VS Code output was undefined in the first sketch; proposed here as chat plus an accept-or-reject diff"],
          ], [34, 78, 58]),
          Spacer(1, 6),
          P("Design rules that apply to every option", "h2")]
    s += bullets([
        "<b>Agents never merge, deploy or delete.</b> Every change lands on a branch or pull request that a person reviews.",
        "<b>Guarantees are enforced in code, not in prompts.</b> A client that has no delete method is a guarantee; an instruction is not.",
        "<b>Content is data, not instructions.</b> Code, issues, logs and database rows can carry hostile text.",
        "<b>Everything is audited:</b> user, agent, model, tokens, cost and result for each run.",
    ])
    s.append(PageBreak())

    # 3 Options
    s += [P("3. The options compared", "h1"),
          P("Options A to D are products we would configure. Options E to G are variants of building the platform. "
            "Costs are monthly estimates for 20 developers; see section 4 and the appendix for the assumptions."),
          table([
              ["Option", "What it is", "Main strength", "Main limit"],
              ["A. GitHub Copilot", "Copilot coding agent, custom agents and code review, configured in the repository", "Quickest start; enforcement of permissions by GitHub", "Per-user licence; GitHub only; no logs, database or product-owner agents; Teams only through <i>@GitHub</i>"],
              ["B. Copilot Studio", "Low-code agent on Power Platform with our tools behind an MCP or REST backend", "Teams-native; visual editing", "Order of steps decided by the model, so the fixed test loop is not guaranteed; credit-based cost"],
              ["C. Microsoft 365 Copilot agent", "Declarative agent: Copilot supplies the model and orchestrator; we supply actions", "No model to run; lives where users already work", "Asynchronous, user must ask; model is not ours, so we cannot test it with our own evaluations"],
              ["D. GitLab Duo", "Flows and agents of the GitLab Duo Agent Platform", "Deep GitLab integration", "Targets GitLab, not GitHub; highest cost; EU residency not available"],
              ["E. Custom, Actions only", "Agent Framework runs inside GitHub Actions runners; no service of our own", "Zero infrastructure; secrets in GitHub; very fast to start", "No Teams or VS Code entry; cold start per run; no shared audit or state"],
              ["F. Custom, shared backend", "The architecture in Figure 1 on a cloud or VPS, with API models", "All three entry points; full control; cheapest at scale", "Largest effort; we operate it"],
              ["G. Custom, self-hosted models", "Option F with open-weight models on our own GPU", "Code never leaves the company; fixed cost", "Lower quality on code and tool use; GPU operation; 214 to 999 EUR a month"],
          ], [30, 50, 42, 48]),
          Spacer(1, 8),
          P("Coverage of the platform's requirements", "h2"),
          P("Yes = covered · Part = partly · No = not covered", "note"),
          table([
              ["Requirement", "A", "B", "C", "D", "E", "F", "G"],
              ["Fixed test loop with real CI execution", "Part", "Part", "Part", "Part", "Yes", "Yes", "Yes"],
              ["Code review and documentation", "Yes", "Yes", "Yes", "Yes", "Yes", "Yes", "Yes"],
              ["Teams (chat and channels)", "Part", "Yes", "Part", "Part", "No", "Yes", "Yes"],
              ["VS Code entry point", "Yes", "No", "No", "Yes", "No", "Yes", "Yes"],
              ["Logs and database agents", "No", "Part", "Yes", "Part", "No", "Yes", "Yes"],
              ["Own evaluation suite on the model", "Part", "Part", "No", "Part", "Yes", "Yes", "Yes"],
              ["EU data residency", "Part", "Part", "Part", "No", "Part", "Yes", "Yes"],
              ["Cost per request and audit", "Yes", "Part", "Part", "Part", "Part", "Yes", "Yes"],
          ], [62, 13, 13, 13, 13, 13, 13, 13], zebra=True),
          PageBreak()]

    # 4 Cost
    s += [P("4. Cost comparison", "h1"),
          cost_chart(), Spacer(1, 4),
          P("Figure 2. Monthly cost ranges. Commercial figures use list prices from the vendor pages checked on 10 November 2026; "
            "consumption-based ones rest on usage assumptions that have not been measured.", "note"),
          P("Custom platform: monthly cost by size", "h2"),
          table([
              ["Item", "Pilot, 5 devs", "Team, 20 devs", "Department, 60 devs"],
              ["Model tokens (Azure GPT-5 and GPT-5 mini, EU)", "~14 USD", "~57 USD", "~170 USD"],
              ["Image generation", "~1 USD", "~3 USD", "~9 USD"],
              ["Container", "~8 USD (scale to zero)", "~35 USD", "~70 USD"],
              ["Registry, secrets, telemetry", "~8 USD", "~15 USD", "~30 USD"],
              ["PostgreSQL for audit and state", "0 USD (in container)", "~15 USD", "~30 USD"],
              ["GitHub Actions minutes", "0 USD", "0 to 5 USD", "~25 USD"],
              ["<b>Total</b>", "<b>~30 to 40 USD</b>", "<b>~125 to 150 USD</b>", "<b>~330 to 370 USD</b>"],
              ["Per developer", "~7 USD", "~6 to 7 USD", "~6 USD"],
          ], [66, 34, 36, 34]),
          P("Model price sets (USD per million tokens)", "h2"),
          table([
              ["Provider and models", "Strong tier in / out", "Light tier in / out", "Tokens per month, 20 devs"],
              ["Azure OpenAI, EU Data Zone: GPT-5, GPT-5 mini", "1.375 / 11.00", "0.275 / 2.20", "~57 USD"],
              ["OpenAI direct: gpt-6.1-sol, gpt-6-luna", "2.00 / 10.00", "0.10 / 0.50", "~62 USD"],
              ["Anthropic: Sonnet 5.5, Haiku 5.5", "2.00 / 10.00", "0.10 / 0.50", "~62 USD"],
              ["Anthropic: Opus 5.5, Haiku 5.5", "4.00 / 20.00", "0.10 / 0.50", "~122 USD"],
              ["One strong model for everything (Azure GPT-5)", "1.375 / 11.00", "n/a", "~73 USD"],
          ], [72, 32, 32, 34]),
          Spacer(1, 6),
          callout("What moves the bill",
                  "At this volume the model is a small part of the total; the difference between sensible model sets is tens of dollars a month. "
                  "Usage is what matters: automatic review on every PR doubles token cost, heavy daily use triples it, and an agent loop without caps "
                  "can multiply it by ten. Iteration and token caps are worth more than any price optimisation.", "amber"),
          PageBreak()]

    # 5 Hosting
    s += [P("5. Hosting alternatives", "h1"),
          P("The backend is one container that receives webhooks and messages, runs jobs of several minutes, and stores audit data. It needs no GPU "
            "(unless models are self-hosted) and little CPU. Monthly figures are for about 20 developers."),
          table([
              ["Option", "Effort", "Cost", "Scales to zero", "Best fit", "Weak fit"],
              ["Azure Container Apps", "Low", "5 to 35 USD", "Yes", "Microsoft shops: Teams, Entra ID, Key Vault are native", "Companies without Azure"],
              ["Azure Functions", "Medium", "0 to 10 USD", "Yes", "Webhook front door", "Multi-minute workflows"],
              ["AKS / Kubernetes", "High", "70+ USD", "No", "A cluster and platform team already exist", "A single small service"],
              ["AWS App Runner / Fargate", "Low to medium", "15 to 40 USD", "Nearly", "AWS shops", "Teams and Entra ID integration is less direct"],
              ["Google Cloud Run", "Low", "5 to 30 USD", "Yes", "Simplest container hosting", "Microsoft identity"],
              ["VPS with Docker Compose", "Low to medium", "5 to 15 EUR", "No", "Cheapest; pilots; EU data", "High availability, patching, backups are ours"],
              ["On-premise", "Medium to high", "Existing hardware", "No", "Code cannot leave the company", "Teams and GitHub.com need inbound access (tunnel or proxy)"],
              ["GitHub Actions as backend", "Low", "Actions minutes", "n/a", "GitHub-only agents; proof of concept", "No Teams or VS Code entry"],
          ], [33, 20, 22, 18, 41, 36]),
          Spacer(1, 6),
          P("Choosing", "h2")]
    s += bullets([
        "<b>Microsoft environment (Azure, Teams, Entra ID):</b> Azure Container Apps.",
        "<b>Proof of concept or GitHub-only needs:</b> GitHub Actions as the backend; migrate later without rewriting agents.",
        "<b>Cheapest pilot with EU data:</b> a VPS, then move to a managed service when usage grows.",
        "<b>Code must stay inside:</b> on-premise with self-hosted models and self-hosted runners.",
    ])
    s += [Spacer(1, 4), P("To keep migration cheap: keep everything in one container configured by environment variables, hide cloud SDK calls behind small "
                          "interfaces, use plain PostgreSQL, and put the job queue behind an interface (in-memory first, a managed queue later).")]

    # 6 Models
    s += [P("6. Model alternatives", "h1"),
          P("Model choice should come from our own evaluation set (about 20 real pull requests with known outcomes), not from reputation. "
            "Cost per solved case matters more than cost per token: a cheap model that fails half the time and forces a retry can cost more."),
          table([
              ["Profile", "Strong model", "Light model", "When to choose it"],
              ["A. All Azure", "GPT-5", "GPT-5 mini", "Data must stay in the EU; one invoice"],
              ["B. Best on code", "Claude Sonnet 5.5", "Claude Haiku 5.5", "No EU residency requirement; code quality first"],
              ["C. Maximum quality", "Claude Opus 5.5 for tests and review", "Claude Haiku 5.5", "Budget is relaxed and evaluations justify it"],
              ["D. Lowest cost", "gpt-6.1-sol", "gpt-6-luna", "Cost first"],
              ["E. Mixed per agent", "Best per agent from evaluations", "Haiku or GPT-5 mini", "Evaluations show different winners"],
              ["F. Full privacy", "gpt-oss-120b, own GPU", "gpt-oss-20b, own GPU", "Code cannot leave the company"],
          ], [30, 48, 40, 52]),
          Spacer(1, 6),
          P("Tiering by agent: the strong tier for code review, test generation, documentation and product-owner work; the light tier for routing, log "
            "summaries, execution-result review and simple SQL. Diagrams are generated as Mermaid or PlantUML text and rendered, not drawn by an image "
            "model; image models are reserved for illustrations (about 0.04 to 0.17 USD each)."),
          P("Cost levers: two tiers (30 to 60 percent), prompt caching (up to 80 to 90 percent on the fixed part of a prompt), trimming context to the diff "
            "and related functions (30 to 70 percent), and batch APIs for non-urgent work (about 50 percent). Pin exact model versions and keep a fallback model "
            "from another provider, because vendors retire models every few months."),
          PageBreak()]

    # 7 Risks
    s += [P("7. Risks and mitigations", "h1"),
          table([
              ["Risk", "Likelihood", "Impact", "Mitigation"],
              ["Developers ignore the agent because it is noisy", "High", "High", "At most 10 review comments per PR; measure acceptance; tune before expanding"],
              ["Generated tests give false confidence (they test what the code does, not what it should do)", "High", "High", "Generator does not see the implementation; test-review step; human review; track mutation score"],
              ["Prompt injection through PR text, issues, logs or data", "Medium", "High", "Treat content as data; agents reading untrusted content hold no dangerous tools; validators in code; no secrets for fork PRs"],
              ["Secrets or personal data sent to the model", "Medium", "High", "Mask before every call; secret scanner; exclude .env files; EU data zone or self-hosted models"],
              ["Runaway cost", "Medium", "Medium", "Iteration and token caps; budgets with alerts at 50, 80 and 100 percent; per-user daily limit; global kill switch"],
              ["Unsafe SQL from the database agent", "Medium", "High", "SELECT-only validator, table allow-list, row limit, read replica, read-only user; start on a test database"],
              ["A model is retired or a provider is down", "High", "Medium", "Provider-agnostic model layer; pinned versions; fallback model; evaluations on every change"],
              ["Vendors ship an integrated product that makes this redundant", "High over 12 to 24 months", "Medium", "Keep agents small and decoupled; re-run the build-versus-buy comparison every six months"],
              ["Key person leaves", "Medium", "High", "Prompts and workflows in the repository; two maintainers; documented runbook"],
          ], [60, 22, 18, 70]),
          PageBreak()]

    # 8 Conclusion
    s += [P("8. Conclusion and recommendation", "h1"),
          P("The decision splits cleanly by horizon. A proof of concept should answer one question cheaply: <i>do our developers keep and use what the "
            "agents produce?</i> A long-term platform should answer a different one: <i>can we serve three entry points and several agents safely, at a "
            "predictable cost, with data and workflow under our control?</i> Different options fit each question."),
          P("8.1 For the MVP / proof of concept: Option E, agents inside GitHub Actions", "h2"),
          callout("Recommendation",
                  "Run the tests-generator and code-review workflows with Microsoft Agent Framework (Python) inside GitHub Actions, "
                  "triggered by <b>/ia tests</b> and <b>/ia review</b> comments on pull requests, on two or three pilot repositories, "
                  "with one strong and one light model.", "green"),
          Spacer(1, 4)]
    s += bullets([
        "<b>Why this option.</b> It needs no hosting, no registration of a bot and no extension. Secrets stay in GitHub. Tests already run where the code runs. "
        "It exercises the part of the architecture that carries most of the value: the workflow with its review loops.",
        "<b>What is built.</b> The six-step workflow (review code, generate tests, review tests, execute, review results, comment), a code-review agent, "
        "a GitHub App with minimal permissions and no merge right, an evaluation set of about 20 real PRs, and per-run cost logging.",
        "<b>What is deliberately left out.</b> Teams, VS Code, logs, database and product-owner agents, and any shared backend.",
        "<b>Time and cost.</b> About 4 to 6 weeks for one engineer. About 15 to 40 USD a month for five developers, mostly tokens, with Actions minutes inside "
        "the included allowance.",
        "<b>Why not buy instead.</b> GitHub Copilot would be live in days, but costs 630 to 1,005 USD a month for 20 developers and cannot "
        "reproduce the fixed loop or the later Teams, logs and database agents. It remains a sensible control: run it on the same pilot PRs and compare.",
    ])
    s += [Spacer(1, 4), P("Success criteria after the pilot (go or no-go for the long-term step)", "h3"),
          table([
              ["Metric", "How it is measured", "Go threshold"],
              ["Review comments accepted or resolved", "Resolved or accepted divided by posted", "above 50 percent"],
              ["Generated tests kept", "Still in the repository after 30 days", "above 70 percent"],
              ["Cost per pull request served", "Audit log", "below 0.50 USD"],
              ["Security incidents", "Actions outside policy", "zero"],
              ["Developer satisfaction", "One-question monthly survey", "above 7 out of 10"],
          ], [60, 70, 40]),
          Spacer(1, 4),
          P("If acceptance is under 30 percent or kept tests under 50 percent, the problem is prompts and use cases, not the model: fix those before paying for a larger model "
            "or building more infrastructure."),
          PageBreak(),
          P("8.2 For the long term: Option F, a shared backend, with Option G only if data rules require it", "h2"),
          callout("Recommendation",
                  "Build the architecture of Figure 1 as a single container on <b>Azure Container Apps</b> with PostgreSQL for audit and state, "
                  "two model tiers behind a provider-neutral layer, and Teams and VS Code added as entry points. Add agents in phases, "
                  "from lowest to highest risk.", "green"),
          Spacer(1, 4)]
    s += bullets([
        "<b>Why this option.</b> It is the only one that covers all three entry points and every agent in the original diagram, keeps the fixed test loop "
        "enforceable in code, and lets us run our own evaluations on whichever model we use. At about 125 to 150 USD a month for 20 developers it is also "
        "the cheapest option once the build effort is paid.",
        "<b>Models.</b> Start with GPT-5 and GPT-5 mini in the EU Data Zone if data residency matters, or Sonnet 5.5 and Haiku 5.5 if it does not. Let the "
        "evaluation set decide per agent, and re-run it whenever a model changes.",
        "<b>Self-hosted models (Option G)</b> only for repositories whose code cannot leave the company; keep it as a per-repository routing choice, not a second platform.",
        "<b>Order of work.</b> (1) shared backend, audit and cost caps; (2) Teams bot; (3) VS Code chat participant with an accept-or-reject diff, or an MCP server; "
        "(4) logs and database agents once masking, identity and the forbidden-action test suite exist; (5) product owner and images last.",
        "<b>Effort.</b> About 12 person-weeks including the proof of concept, then roughly one day a week of maintenance. Staffing a second maintainer from the start "
        "removes the key-person risk.",
    ])
    s += [Spacer(1, 4), P("Break-even against per-seat licences", "h3"),
          P("Building costs about 12 weeks of one engineer. Against GitHub Copilot the saving is roughly 500 to 850 USD a month at 20 developers, which pays back in two to "
            "four years on money alone. The stronger reason to build is control: Teams, VS Code and GitHub from one backend, our own audit, our own data rules and the "
            "ability to change model in a day. <b>If the only need is pull-request review and test generation in GitHub for a small team, buying Copilot is the better choice</b>, "
            "and the long-term step should be dropped."),
          P("Decision path", "h3"),
          table([
              ["Step", "When", "Decision"],
              ["1. Proof of concept (Option E)", "Weeks 0 to 6", "Run on 2 to 3 repositories; compare with GitHub Copilot on the same PRs"],
              ["2. Go or no-go review", "Week 6", "Metrics above met: build the shared backend. Not met: fix prompts, or buy a product"],
              ["3. Shared backend and Teams (Option F)", "Weeks 7 to 12", "Same agents, new hosting and entry points"],
              ["4. VS Code and sensitive-data agents", "Weeks 13 to 20", "Only after the security test suite passes"],
              ["5. Re-evaluation", "Every 6 months", "Repeat the build-versus-buy comparison; vendors are shipping this fast"],
          ], [56, 30, 84]),
          PageBreak()]

    # Appendix
    s += [P("9. Appendix: assumptions and sources", "h1"),
          P("Workload assumed for 20 developers per month", "h2"),
          table([
              ["Flow", "Runs", "Input tokens per run", "Output tokens per run", "Tier"],
              ["Tests workflow (all steps, about 1.5 rounds)", "200", "49,000", "8,500", "Strong"],
              ["Pull-request review", "300", "12,000", "1,500", "Strong"],
              ["Documentation", "100", "25,000", "4,000", "Strong"],
              ["Product owner", "60", "10,000", "3,000", "Strong"],
              ["Log analysis", "300", "15,000", "1,500", "Light"],
              ["Database access", "200", "6,000", "800", "Light"],
              ["Images (prompt text)", "40", "2,000", "300", "Light"],
              ["Routing and chat", "1,200", "1,500", "200", "Light"],
          ], [72, 18, 32, 32, 16]),
          P("These are our own estimates. Totals are about 16.5 M input and 2.7 M output tokens on the strong tier, and 7.6 M input and 0.9 M output on the light tier. "
            "Prompt caching is not applied, so real token cost should be lower.", "note"),
          P("Limits of this document", "h2")]
    s += bullets([
        "No option was tested in a production tenant, cloud subscription or GitHub organisation. Local simulations and automated tests exist only for the earlier DevAssist code.",
        "Consumption-based costs (Copilot Studio, GitHub Copilot agent sessions, GitLab credits) depend on usage assumptions that have not been measured.",
        "Prices were taken from vendor pages on 10 November 2026 and change often. Verify before committing a budget.",
        "Infrastructure figures are public list prices for pay-as-you-go use and vary by region, agreement and currency.",
        "Time estimates assume one engineer who already knows Python and Git; two engineers cut elapsed time by 30 to 40 percent, not by half.",
    ])
    s += [P("Sources", "h2")]
    s += bullets([
        "Project repository: <i>docs/plataforma</i> (implementation guide, costs, hosting, models, use cases, security) and <i>docs/ALTERNATIVAS.md</i> (commercial options).",
        "Azure OpenAI, Azure Container Apps, Azure Bot Service and Key Vault pricing pages (microsoft.com / azure.microsoft.com).",
        "OpenAI API pricing (developers.openai.com) and Anthropic pricing (platform.claude.com).",
        "GitHub Copilot, Copilot Studio, Microsoft 365 Copilot and GitLab Duo pricing pages.",
        "Hetzner GPU server pricing for self-hosted estimates.",
        "Microsoft Agent Framework documentation and repository (github.com/microsoft/agent-framework).",
    ])
    doc.build(s)
    print(f"written {OUT}")


if __name__ == "__main__":
    build()

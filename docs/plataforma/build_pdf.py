"""Builds Agent-Platform-Alternatives.pdf (English). Embeds architecture-diagram.png, the diagram supplied by the project owner.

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

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("Agent-Platform-Alternatives.pdf")

FONTS = Path("C:/Windows/Fonts")
for name, file in [("Body", "calibri.ttf"), ("Body-Bold", "calibrib.ttf"), ("Body-Italic", "calibrii.ttf"), ("Body-BoldItalic", "calibriz.ttf"),
                   ("Head", "georgia.ttf"), ("Head-Bold", "georgiab.ttf"), ("Head-Italic", "georgiai.ttf")]:
    pdfmetrics.registerFont(TTFont(name, str(FONTS / file)))
pdfmetrics.registerFontFamily("Body", normal="Body", bold="Body-Bold", italic="Body-Italic", boldItalic="Body-BoldItalic")
pdfmetrics.registerFontFamily("Head", normal="Head", bold="Head-Bold", italic="Head-Italic", boldItalic="Head-Bold")

# Restrained palette: graphite ink, one teal accent, muted semantic colours.
NAVY = colors.HexColor("#1C2B36")      # ink
BLUE = colors.HexColor("#0B6477")      # accent (teal)
LIGHT = colors.HexColor("#E9F2F4")     # accent tint
GREEN = colors.HexColor("#2F7D5C")
GREEN_L = colors.HexColor("#E7F2EC")
AMBER = colors.HexColor("#9A6B14")
AMBER_L = colors.HexColor("#F8F1E0")
RED = colors.HexColor("#9E3B30")
GREY = colors.HexColor("#5F6B76")
RULE = colors.HexColor("#D9DEE3")
PAPER = colors.HexColor("#F3F5F7")
TEXT = colors.HexColor("#222A33")

W, H = A4
M = 20 * mm

S = {
    "body": ParagraphStyle("body", fontName="Body", fontSize=10, leading=14.5, textColor=TEXT, spaceAfter=6, alignment=TA_LEFT),
    "h1": ParagraphStyle("h1", fontName="Head", fontSize=21, leading=26, textColor=NAVY),
    "h2": ParagraphStyle("h2", fontName="Body-Bold", fontSize=13, leading=17, textColor=BLUE, spaceBefore=12, spaceAfter=5),
    "h3": ParagraphStyle("h3", fontName="Body-Bold", fontSize=10.5, leading=14, textColor=NAVY, spaceBefore=8, spaceAfter=3),
    "bullet": ParagraphStyle("bullet", fontName="Body", fontSize=10, leading=14.5, leftIndent=13, bulletIndent=2, spaceAfter=3, textColor=TEXT),
    "cell": ParagraphStyle("cell", fontName="Body", fontSize=8.8, leading=11.2, textColor=TEXT),
    "cellb": ParagraphStyle("cellb", fontName="Body-Bold", fontSize=8.8, leading=11.2, textColor=NAVY),
    "cellh": ParagraphStyle("cellh", fontName="Body-Bold", fontSize=8.8, leading=11.2, textColor=colors.white),
    "cellhd": ParagraphStyle("cellhd", fontName="Body-Bold", fontSize=8.2, leading=10.5, textColor=BLUE),
    "note": ParagraphStyle("note", fontName="Body-Italic", fontSize=8.6, leading=11.5, textColor=GREY, spaceAfter=6),
    "callout": ParagraphStyle("callout", fontName="Body", fontSize=10, leading=14.5, textColor=TEXT),
    "calloutl": ParagraphStyle("calloutl", fontName="Body-Bold", fontSize=8.2, leading=11, textColor=BLUE),
    "toc": ParagraphStyle("toc", fontName="Body", fontSize=11, leading=22, textColor=NAVY),
    "cover_k": ParagraphStyle("cover_k", fontName="Body-Bold", fontSize=9, leading=13, textColor=BLUE, spaceAfter=14),
    "cover_t": ParagraphStyle("cover_t", fontName="Head", fontSize=33, leading=40, textColor=NAVY),
    "cover_s": ParagraphStyle("cover_s", fontName="Body", fontSize=14, leading=20, textColor=GREY),
    "cover_m": ParagraphStyle("cover_m", fontName="Body", fontSize=9.5, leading=14, textColor=GREY),
}


def P(text: str, style: str = "body"):
    if style == "h1":
        num, _, title = text.partition(". ")
        label = f'<font color="#0B6477">{num}</font>&nbsp;&nbsp;{title}' if num.isdigit() else text
        t = Table([[Paragraph(label, S["h1"])]], colWidths=[W - 2 * M])
        t.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 1.2, BLUE), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                               ("BOTTOMPADDING", (0, 0), (-1, -1), 7), ("TOPPADDING", (0, 0), (-1, -1), 0)]))
        return KeepTogether([t, Spacer(1, 10)])
    return Paragraph(text, S[style])


def bullets(items: list[str]) -> list[Paragraph]:
    return [Paragraph(t, S["bullet"], bulletText="•") for t in items]


def table(rows: list[list[str]], widths: list[float], bold_first: bool = True, zebra: bool = True) -> Table:
    data = []
    for i, row in enumerate(rows):
        if i == 0:
            data.append([Paragraph(c.upper() if c else c, S["cellhd"]) for c in row])
        else:
            data.append([Paragraph(c, S["cellb"] if (bold_first and j == 0) else S["cell"]) for j, c in enumerate(row)])
    t = Table(data, colWidths=[w * mm for w in widths], repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), PAPER),
        ("LINEBELOW", (0, 0), (-1, 0), 1.0, NAVY),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, RULE),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]
    t.setStyle(TableStyle(style))
    return t


def callout(title: str, body: str, tone: str = "blue") -> Table:
    bg, bar = {"blue": (LIGHT, BLUE), "green": (GREEN_L, GREEN), "amber": (AMBER_L, AMBER)}[tone]
    inner = [Paragraph(title.upper(), ParagraphStyle("cl", parent=S["calloutl"], textColor=bar)), Spacer(1, 3), Paragraph(body, S["callout"])]
    t = Table([[inner]], colWidths=[W - 2 * M])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("LINEBEFORE", (0, 0), (0, -1), 3.5, bar),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 9),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
    ]))
    return t


# ---------------------------------------------------------------- charts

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
    rh = 18
    h = len(rows) * rh + 36
    d = Drawing(w, h)
    left, right, axis_max = 185, w - 14, 1200.0
    scale = (right - left) / axis_max
    for v in (0, 300, 600, 900, 1200):
        x = left + v * scale
        d.add(Line(x, 14, x, h - 20, strokeColor=RULE, strokeWidth=0.5))
        d.add(String(x, 4, f"${v:,}", fontName="Body", fontSize=7, fillColor=GREY, textAnchor="middle"))
    for i, (name, lo, hi, col) in enumerate(rows):
        y = h - 24 - (i + 1) * rh + 4
        d.add(String(left - 7, y + 2.5, name, fontName="Body", fontSize=8, fillColor=TEXT, textAnchor="end"))
        x_lo, x_hi = left + min(lo, axis_max) * scale, left + min(hi, axis_max) * scale
        d.add(Rect(left, y, max(x_hi - left, 1), 9, fillColor=colors.Color(col.red, col.green, col.blue, alpha=0.25), strokeColor=None))
        d.add(Rect(left, y, max(x_lo - left, 1), 9, fillColor=col, strokeColor=None))
        label = f"${lo:,}–{hi:,}" + ("  (off scale)" if hi > axis_max else "")
        if hi > axis_max:
            d.add(String(left + 6, y + 2, label, fontName="Body-Bold", fontSize=7, fillColor=colors.white))
        else:
            d.add(String(x_hi + 4, y + 1.8, label, fontName="Body", fontSize=7, fillColor=GREY))
    d.add(String(0, h - 9, "Estimated monthly cost, USD (solid = low estimate, light = high estimate)", fontName="Body-Bold", fontSize=8.5, fillColor=NAVY))
    return d


# ---------------------------------------------------------------- page chrome

def cover(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(colors.HexColor("#FBFCFD"))
    canvas.rect(0, 0, W, H, stroke=0, fill=1)
    canvas.setFillColor(BLUE)
    canvas.rect(0, 0, 9 * mm, H, stroke=0, fill=1)
    canvas.setFillColor(NAVY)
    canvas.rect(9 * mm, 0, 1.2 * mm, H, stroke=0, fill=1)
    canvas.setStrokeColor(RULE)
    canvas.line(M + 6 * mm, 78 * mm, W - M, 78 * mm)
    canvas.setFont("Body-Bold", 8.5)
    canvas.setFillColor(GREY)
    canvas.drawString(M + 6 * mm, H - 22 * mm, "ENGINEERING PLATFORM")
    meta = [("Version", "2.0"), ("Date", "30 November 2026"), ("Status", "For decision"), ("Audience", "Engineering leadership, architecture, security"),
            ("Scope", "Options, costs, hosting, models and implementation plan")]
    y = 68 * mm
    for k, v in meta:
        canvas.setFont("Body-Bold", 8.5)
        canvas.setFillColor(BLUE)
        canvas.drawString(M + 6 * mm, y, k.upper())
        canvas.setFont("Body", 10)
        canvas.setFillColor(NAVY)
        canvas.drawString(M + 36 * mm, y, v)
        y -= 7 * mm
    canvas.setFont("Body-Italic", 8.5)
    canvas.setFillColor(GREY)
    canvas.drawString(M + 6 * mm, 20 * mm, "Planning document. Nothing described here has been tested in a production tenant, subscription or GitHub organisation.")
    canvas.restoreState()


def chrome(canvas, doc):
    canvas.saveState()
    canvas.setStrokeColor(RULE)
    canvas.setLineWidth(0.6)
    canvas.line(M, H - 15 * mm, W - M, H - 15 * mm)
    canvas.setFont("Body-Bold", 7.6)
    canvas.setFillColor(BLUE)
    canvas.drawString(M, H - 12 * mm, "AGENT PLATFORM FOR CODE, TESTS AND DOCUMENTATION")
    canvas.setFont("Body", 7.6)
    canvas.setFillColor(GREY)
    canvas.drawRightString(W - M, H - 12 * mm, "Version 2.0  ·  30 November 2026")
    canvas.line(M, 15 * mm, W - M, 15 * mm)
    canvas.drawString(M, 10.5 * mm, "Planning document. Estimates, not measurements. Verify prices before committing a budget.")
    canvas.setFont("Body-Bold", 8)
    canvas.setFillColor(NAVY)
    canvas.drawRightString(W - M, 10.5 * mm, f"{doc.page}")
    canvas.restoreState()


# ---------------------------------------------------------------- content

DIAGRAM = Path(__file__).with_name("architecture-diagram.png")


def phase(num: str, title: str, goal: str, steps: list[tuple[str, str]], deliverable: str, done: str, effort: str) -> list:
    """One implementation phase: header bar, goal, numbered steps (what + why), deliverable, exit test."""
    head = Table([[Paragraph(f"<b>{num}</b>", S["cellh"]), Paragraph(f"<b>{title}</b>", S["cellh"]), Paragraph(effort, S["cellh"])]],
                 colWidths=[16 * mm, 118 * mm, 36 * mm])
    head.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), BLUE), ("TOPPADDING", (0, 0), (-1, -1), 6),
                              ("BOTTOMPADDING", (0, 0), (-1, -1), 6), ("LEFTPADDING", (0, 0), (-1, -1), 8),
                              ("RIGHTPADDING", (0, 0), (-1, -1), 8), ("ALIGN", (2, 0), (2, 0), "RIGHT")]))
    rows = [["#", "What you do", "Why it matters"]] + [[str(i), a, b] for i, (a, b) in enumerate(steps, 1)]
    body = table(rows, [8, 92, 70], bold_first=False)
    foot = Table([[Paragraph(f"<b>Deliverable.</b> {deliverable}", S["cell"]), Paragraph(f"<b>Done when.</b> {done}", S["cell"])]],
                 colWidths=[85 * mm, 85 * mm])
    foot.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), LIGHT), ("LINEBEFORE", (0, 0), (0, -1), 3, BLUE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                              ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                              ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7)]))
    return [KeepTogether([head, Spacer(1, 2), P(f"<b>Goal.</b> {goal}", "body")]), body, Spacer(1, 2), foot, Spacer(1, 12)]


def category(name: str, question: str, mvp: str, long: str, alts: str, why: str) -> list:
    t = Table([
        [Paragraph(f"<b>{name}</b>", S["cellh"]), Paragraph(question, S["cellh"])],
        [Paragraph("<b>MVP / PoC</b>", ParagraphStyle("mv", parent=S["cellb"], textColor=BLUE)), Paragraph(mvp, S["cell"])],
        [Paragraph("<b>Long term</b>", S["cellb"]), Paragraph(long, S["cell"])],
        [Paragraph("<b>Alternatives</b>", S["cellb"]), Paragraph(alts, S["cell"])],
        [Paragraph("<b>Why</b>", S["cellb"]), Paragraph(why, S["cell"])],
    ], colWidths=[26 * mm, 144 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), BLUE), ("BACKGROUND", (0, 1), (1, 1), LIGHT),
        ("BACKGROUND", (0, 2), (1, 2), PAPER), ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7),
    ]))
    return [KeepTogether([t, Spacer(1, 9)])]


def build() -> None:
    doc = BaseDocTemplate(
        str(OUT), pagesize=A4, leftMargin=M, rightMargin=M, topMargin=22 * mm, bottomMargin=20 * mm,
        title="Agent Platform for Code, Tests and Documentation: Options, Proposals and Implementation Plan",
        author="Engineering Platform Team", subject="Architecture options, proposals per category, costs and implementation plan",
    )
    frame = Frame(M, 20 * mm, W - 2 * M, H - 42 * mm, id="f", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    cover_frame = Frame(M + 6 * mm, 90 * mm, W - 2 * M - 6 * mm, H - 125 * mm, id="c", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([
        PageTemplate(id="cover", frames=[cover_frame], onPage=cover),
        PageTemplate(id="body", frames=[frame], onPage=chrome),
    ])
    s: list = []

    # ------------------------------------------------------------ cover
    s += [Spacer(1, 22 * mm), P("DECISION DOCUMENT", "cover_k"),
          P("Agent Platform for Code, Tests and Documentation", "cover_t"), Spacer(1, 14),
          P("Options, proposals per category, costs and step-by-step implementation plan for a Microsoft Agent Framework platform "
            "reachable from VS Code, Teams and GitHub", "cover_s"),
          NextPageTemplate("body"), PageBreak()]

    # ------------------------------------------------------------ contents
    s += [P("Contents", "h1")]
    toc = ["Executive summary", "The target architecture, explained", "The options compared", "Proposals by category",
           "Step-by-step implementation plan", "Cost comparison", "Hosting alternatives in detail", "Model alternatives in detail",
           "Risks and mitigations", "Conclusion: MVP / PoC and long term", "Appendix: assumptions and sources"]
    for n, t in enumerate(toc, 1):
        s.append(P(f'<font color="#0B6477"><b>{n:02d}</b></font>&nbsp;&nbsp;&nbsp;{t}', "toc"))
    s += [Spacer(1, 10),
          callout("How to read this document",
                  "Sections 1 and 10 are enough to make a decision. Section 2 explains the architecture diagram element by element. "
                  "Section 4 gives one concrete proposal for each decision (hosting, models, entry points and so on), once for the MVP and once for the long term. "
                  "Section 5 is the step-by-step build plan. Sections 6 to 9 hold the evidence. A deeper implementation guide (in Spanish) is in "
                  "<i>docs/plataforma</i> in the project repository."),
          Spacer(1, 14), P("Document control", "h3"),
          table([["Item", "Detail"],
                 ["Version", "2.0, 30 November 2026"],
                 ["Status", "For decision"],
                 ["Basis of figures", "Vendor list prices checked on 10 November 2026; usage figures are estimates"],
                 ["Recommended review", "At the end of the MVP (week 6) and then every six months"]], [40, 130])]
    s.append(PageBreak())

    # ------------------------------------------------------------ 1 Executive summary
    s += [P("1. Executive summary", "h1"),
          P("The goal is a shared platform of AI agents that reviews code, generates and runs tests, writes documentation and helps with logs, "
            "data questions and product refinement. Developers reach it from <b>VS Code or Visual Studio</b>, <b>Microsoft Teams</b> and "
            "<b>GitHub</b>. The platform returns results as chat replies, pull-request comments, commits, issues and new pull requests."),
          P("We compared <b>seven ways</b> to get there: four commercial products that need little or no code, and three variants of building the "
            "platform ourselves. No option wins on every axis."),
          table([
              ["", "Buy a product", "Build the platform"],
              ["Time to first value", "Days", "4 to 6 weeks (proof of concept), about 12 weeks (full platform)"],
              ["Monthly cost, 20 developers", "246 to 3,554 USD", "About 125 to 150 USD (Azure)"],
              ["Covers Teams, VS Code and GitHub", "Partially, one surface each", "Yes, one backend for all three"],
              ["Control of data and workflow", "Limited to the vendor's model", "Full"],
              ["Engineering effort", "Low", "About 12 person-weeks, then roughly 1 day a week"],
          ], [48, 55, 67]),
          Spacer(1, 8),
          P("Our proposal at a glance", "h2"),
          table([
              ["Decision", "MVP / proof of concept", "Long term"],
              ["Where the agents run", "Inside GitHub Actions runners (no backend of our own)", "One container on Azure Container Apps"],
              ["Entry points", "GitHub only (comment commands on PRs)", "GitHub, then Teams, then VS Code"],
              ["Models", "One strong and one light model; Azure GPT-5 and GPT-5 mini, or Claude Sonnet 5.5 and Haiku 5.5", "Same two tiers, chosen per agent by our own evaluations"],
              ["Agents", "Tests workflow and code review", "Plus documentation, logs, database, product owner, images, in that order"],
              ["Cost per month", "About 15 to 40 USD (5 developers)", "About 125 to 150 USD (20 developers)"],
              ["Time", "4 to 6 weeks", "About 12 weeks in total"],
          ], [38, 68, 64]),
          Spacer(1, 8),
          callout("Move from MVP to long term only if the pilot proves it",
                  "Go if more than 50 percent of review comments are accepted, more than 70 percent of generated tests are kept after 30 days, "
                  "cost per pull request is below 0.50 USD and there are no security incidents. Details in section 10.", "green"),
          PageBreak()]

    # ------------------------------------------------------------ 2 Architecture
    s += [P("2. The target architecture, explained", "h1"),
          P("Figure 1 is the architecture we were asked to evaluate. It has three entry points, a connection layer for each, one shared backend "
            "that hosts Microsoft Agent Framework and the agents, one or more models, and an output for each entry point. "
            "This section walks through it in the order a request travels."),
          Image(str(DIAGRAM), width=W - 2 * M, height=(W - 2 * M) * 1664 / 2000), Spacer(1, 4),
          P("Figure 1. Target architecture (provided diagram). The output marked \"????\" for VS Code is proposed in section 4.", "note"),
          P("Reading the diagram", "h3"),
          P("<b>Green</b> boxes are where requests start and the adapters that carry them. The <b>blue</b> area is the one shared backend: Microsoft Agent Framework "
            "hosts the tests workflow (yellow, dashed) and the independent agents on the right, and all of them use the model on the far right. "
            "<b>Red</b> boxes are the outputs. Arrows inside the yellow box show the two loops: tests rejected by the reviewer return to the generator, "
            "and failed runs return to the generator when the test is at fault."),
          PageBreak(),
          P("2.1 How one request travels, step by step", "h2"),
          table([
              ["Step", "Diagram element", "What happens", "Why it is built this way"],
              ["1", "Entry point", "A developer types in VS Code, writes in a Teams chat, or comments on a GitHub pull request", "Developers stay in the tool they already use; nothing new to open"],
              ["2", "Connection", "A thin adapter turns the event into the same request format: a VS Code extension, a Teams bot, or a GitHub Actions workflow", "Adapters hold no agent logic, so an agent is written once and works from all three places"],
              ["3", "Shared backend", "One API receives the request, checks who is calling, writes an audit record, applies cost limits and starts the right agent or workflow in the background", "Teams and GitHub give up after about 10 to 15 seconds; accepting quickly and working asynchronously avoids time-outs"],
              ["4", "Microsoft Agent Framework", "The framework runs the agent or the workflow graph: it calls the model, calls tools, passes messages between steps and enforces loops", "A workflow graph makes the order of steps and the retry limits explicit, instead of leaving them to the model"],
              ["5", "Model", "Agents send prompts to a strong or light model and receive text or tool calls", "A provider-neutral layer means changing OpenAI for Anthropic is configuration, not a rewrite"],
              ["6", "Tools", "Agents act through narrow tools: read a PR, run a workflow in Actions, post a comment, query a replica", "Permissions live in the tools, not in the prompt, so an agent cannot do what its tools do not allow"],
              ["7", "Output", "Results return to the place the request came from, plus GitHub when a change is proposed", "The person sees the answer where they asked, and every change is a reviewable commit or PR"],
          ], [10, 30, 70, 60], bold_first=False),
          P("2.2 The tests-generator workflow, node by node", "h2"),
          P("This is the yellow box in Figure 1. It is the core of the platform and the best candidate for the first build."),
          table([
              ["Node (diagram)", "Type", "What it does", "What can go wrong, and the guard"],
              ["Review Code Agent", "LLM agent", "Reads the diff and the code around it; decides what behaviour needs tests and flags risky areas", "Misses context. Guard: gets the PR description and linked issue as the specification"],
              ["Generate Tests Agent", "LLM agent", "Writes the tests from the review notes and the function signatures, ideally without seeing the implementation", "Tests that copy the code's bugs. Guard: separate reviewer node and specification-first prompt"],
              ["Review Tests Agent", "LLM agent", "Rejects trivial tests, missing assertions, order dependence, copy-the-implementation tests; sends them back to the generator (the loop in the diagram)", "Endless loop. Guard: at most 3 rounds, then stop and report"],
              ["Execute Tests Tool", "Plain code, no LLM", "Starts a GitHub Actions workflow on a branch with the new tests and waits for the result", "Running untrusted code. Guard: it runs in Actions, in an isolated runner, not in our backend"],
              ["Review Execution Results Agent", "LLM agent", "Reads the CI result and decides: the test is wrong (back to the generator) or the code has a real bug (report it)", "Hiding a real bug by weakening a test. Guard: the agent may fix tests but never production code"],
              ["Post comments on GitHub PR", "Plain code, no LLM", "Publishes one summary comment and commits only test files to a branch", "Noise or unsafe writes. Guard: path allow-list (tests only), one comment, no merge right"],
          ], [34, 20, 62, 54], bold_first=True),
          P("2.3 The other agents in the diagram", "h2"),
          table([
              ["Agent", "Purpose", "Data it touches", "Risk"],
              ["Generate Docu Agent", "README, API docs, changelog, migration notes, as a documentation PR", "Source code", "Low"],
              ["Log Analyzer Agent", "Groups errors, correlates with recent deployments, suggests a probable cause", "Production logs (personal data possible)", "Medium"],
              ["DataBase Access Agent", "Turns a business question into a read-only query and returns the result with the query used", "Production data", "High"],
              ["Product Owner Agent", "Turns an idea into user stories, acceptance criteria, open questions and duplicates", "Issues and backlog", "Low"],
              ["Generate Images Agent", "Illustrations; diagrams are generated as text (Mermaid) and rendered instead", "None", "Low"],
          ], [36, 66, 44, 24]),
          Spacer(1, 14)]

    # ------------------------------------------------------------ 3 Options
    s += [P("3. The options compared", "h1"),
          P("Options A to D are products we would configure. Options E to G are variants of building the platform. "
            "Costs are monthly estimates for 20 developers; see section 6 and the appendix for assumptions."),
          table([
              ["Option", "What it is", "Main strength", "Main limit"],
              ["A. GitHub Copilot", "Copilot coding agent, custom agents and code review, configured in the repository", "Quickest start; permissions enforced by GitHub", "Per-user licence; GitHub only; no logs, database or product-owner agents; Teams only through <i>@GitHub</i>"],
              ["B. Copilot Studio", "Low-code agent on Power Platform with our tools behind an MCP or REST backend", "Teams-native; visual editing", "Order of steps decided by the model, so the fixed test loop is not guaranteed; credit-based cost"],
              ["C. Microsoft 365 Copilot agent", "Declarative agent: Copilot supplies the model and orchestrator; we supply actions", "No model to run; lives where users already work", "Asynchronous, user must ask; the model is not ours, so we cannot test it with our own evaluations"],
              ["D. GitLab Duo", "Flows and agents of the GitLab Duo Agent Platform", "Deep GitLab integration", "Targets GitLab, not GitHub; highest cost; EU residency not available"],
              ["E. Custom, Actions only", "Agent Framework runs inside GitHub Actions runners; no service of our own", "Zero infrastructure; secrets in GitHub; very fast to start", "No Teams or VS Code entry; cold start per run; no shared audit or state"],
              ["F. Custom, shared backend", "The architecture of Figure 1 on a cloud or VPS, with API models", "All three entry points; full control; cheapest at scale", "Largest effort; we operate it"],
              ["G. Custom, self-hosted models", "Option F with open-weight models on our own GPU", "Code never leaves the company; fixed cost", "Lower quality on code and tool use; GPU operation; 214 to 999 EUR a month"],
          ], [30, 50, 42, 48]),
          Spacer(1, 8),
          KeepTogether([P("Coverage of the platform's requirements", "h2"),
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
          ], [62, 13, 13, 13, 13, 13, 13, 13])]),
          Spacer(1, 14)]

    # ------------------------------------------------------------ 4 Proposals by category
    s += [P("4. Proposals by category", "h1"),
          P("For every decision below we give one proposal for the MVP and one for the long term, the alternatives we considered, and the reason. "
            "The proposals are consistent with each other: the MVP choices can be reused when the platform grows, so the pilot is not throwaway work.")]
    s += [P("4.1 Entry points and connections", "h2")]
    s += category("Entry point: GitHub", "Where do developers meet the agents first?",
                  "GitHub only. A workflow reacts to <b>/ia tests</b> and <b>/ia review</b> comments on a pull request and runs the agent.",
                  "Add an automatic trigger on pull requests for critical paths only; keep the comment commands for everything else.",
                  "Automatic on every PR (doubles token cost and adds noise); a GitHub App with a webhook server (needs a backend).",
                  "Pull requests are where the value is and where results can be measured. On-demand triggers make cost proportional to real interest.")
    s += category("Entry point: Teams", "How do people talk to the platform in chat?",
                  "Not in the MVP.",
                  "Azure Bot (free, single-tenant) with the Microsoft 365 Agents SDK, served by the same container. Reply \"working on it\" at once, then send the result as a proactive message with an adaptive card.",
                  "Copilot Studio agent (low-code, credit cost); Microsoft 365 Copilot declarative agent (needs licences); Power Automate notifications only.",
                  "A bot in our own backend reuses every agent and keeps the audit in one place. Map each Teams user to a GitHub user so the agent never exceeds that user's rights.")
    s += category("Entry point: VS Code and Visual Studio", "How do developers use it from the editor?",
                  "Not in the MVP.",
                  "A VS Code chat participant (<i>@platform</i>) that sends the open file, selection and branch to the backend, streams the answer and offers accept-or-reject buttons. Optionally expose the agents as an MCP server so any compatible client can use them without our extension.",
                  "Full custom extension with its own views; Visual Studio VSIX (only if many users are on Visual Studio); rely on GitHub Copilot custom agents.",
                  "A chat participant is the least code for the most value. An MCP server avoids maintaining an extension at all.")
    s += category("Output marked \"????\" (VS Code)", "What should the VS Code output be?",
                  "Not in the MVP; results appear as PR comments on GitHub.",
                  "Chat reply with markdown and file links, plus a <b>diff view</b> of proposed tests or docs that is applied only after explicit acceptance. Findings from reviews can also appear in the Problems panel.",
                  "Write straight to disk (unsafe); open a terminal task that runs tests locally.",
                  "Showing a diff keeps the human in control, which matches the rule that agents never change things without review.")
    s += [P("4.2 Backend, hosting and runtime", "h2")]
    s += category("Backend language and framework", "What does the shared backend run on?",
                  "Python with Microsoft Agent Framework, running inside the Actions job.",
                  "Python with Agent Framework behind FastAPI (one <b>/v1/run</b> endpoint used by every entry point). Choose .NET instead if the whole stack is Microsoft and the team prefers it.",
                  "LangGraph or other agent libraries; plain SDK calls with no framework.",
                  "Agent Framework gives graph workflows with explicit loops and typed messages, the exact shape of the tests workflow. Python is the language of the tests and has the richest tooling.")
    s += category("Hosting", "Where does the backend run?",
                  "<b>GitHub Actions</b> runners. No server, no cost beyond the included minutes, secrets stay in GitHub.",
                  "<b>Azure Container Apps</b>: one container, scale to zero or one minimum replica, managed identity to Key Vault and the database, certificates included.",
                  "Hetzner VPS with Docker Compose (cheapest, EU, you patch it); Cloud Run or AWS App Runner (if the company uses those clouds); Kubernetes (only if a cluster exists); on-premise (if code cannot leave).",
                  "Actions is the fastest way to prove value with no infrastructure. Container Apps is the natural home when Teams and Entra ID are involved, and it scales to cost almost nothing at low use.")
    s += category("Execution of generated tests", "Where does generated code run?",
                  "In the repository's own GitHub Actions workflow, started by <i>workflow_dispatch</i> on a branch.",
                  "The same. The backend never executes customer code.",
                  "A sandbox container in the backend (more work, more risk); a local run from the VS Code extension (developer machine only).",
                  "The code runs where it already runs, with its dependencies and limits, in an isolated and disposable runner.")
    s += category("State, audit and queue", "What do we store and how do jobs wait?",
                  "A JSON line per run uploaded as an Actions artifact; no database.",
                  "PostgreSQL (managed, small tier) for audit and state; an in-process queue first, a managed queue (Service Bus or similar) when more than about 50 jobs run at once.",
                  "SQLite for the pilot; Redis only if context is reused heavily; no audit (not acceptable beyond a pilot).",
                  "Audit with tokens and cost per run is what lets us control spend and debug. Keep the queue behind an interface so it can change later.")
    s += [P("4.3 Models", "h2")]
    s += category("Model provider and tiers", "Which models do we use?",
                  "Two tiers from one provider. If data must stay in the EU: Azure OpenAI Data Zone, GPT-5 (strong) and GPT-5 mini (light). If not: Claude Sonnet 5.5 and Haiku 5.5.",
                  "Same two tiers, chosen <b>per agent</b> by our evaluation set (about 20 real PRs). Add a fallback model from a second provider. Self-hosted open-weight models only for repositories that cannot leave the company.",
                  "Opus 5.5 for tests and review if evaluations justify it; gpt-6.1-sol and gpt-6-luna for lowest cost; gpt-oss-120b and gpt-oss-20b on our own GPU.",
                  "At this volume the model is a minor cost, so quality should decide. Pin exact versions and re-run the evaluations on every change.")
    s.append(P("Model per agent (proposal)", "h3"))
    s.append(table([
        ["Agent", "Tier", "MVP choice", "Long-term choice"],
        ["Review code", "Strong", "GPT-5 or Sonnet 5.5", "Best of both on evaluations; Opus 5.5 if it pays back"],
        ["Generate tests", "Strong", "GPT-5 or Sonnet 5.5", "Best on evaluations, with compile-and-run pass rate as the score"],
        ["Review tests", "Light or strong", "Same as generator", "Test light first; move up only if it misses trivial tests"],
        ["Review execution results", "Light", "GPT-5 mini or Haiku 5.5", "Same"],
        ["Documentation", "Strong (light for changelog)", "Not in MVP", "GPT-5 or Sonnet 5.5"],
        ["Log analysis", "Light, long context", "Not in MVP", "Haiku 5.5 or GPT-5 mini, after masking"],
        ["Database access", "Light", "Not in MVP", "Haiku 5.5 or GPT-5 mini; validator is plain code"],
        ["Product owner", "Strong", "Not in MVP", "GPT-5 or Sonnet 5.5"],
        ["Images", "Image model", "Not in MVP", "Text diagrams as Mermaid; image model only for illustrations"],
        ["Routing and chat", "Light", "Not needed (commands)", "Haiku 5.5 or GPT-5 mini"],
    ], [38, 34, 44, 54]))
    s.append(Spacer(1, 8))
    s += [P("4.4 Security, operations and governance", "h2")]
    s += category("Identity and secrets", "How do we authenticate and keep keys safe?",
                  "A GitHub App with minimal permissions and no merge right; model key in GitHub Actions secrets, scoped to the pilot repositories.",
                  "Entra ID for Teams and VS Code users; managed identity to the model and database; Key Vault for the App private key; rotation schedule; user mapping so the agent never exceeds the user's rights.",
                  "Personal access tokens (rejected: too broad and tied to a person); keys in environment files (rejected).",
                  "Least privilege limits the damage of any mistake or leak.")
    s += category("Observability, evaluation and cost control", "How do we know it works and what it costs?",
                  "Evaluation set of about 20 real PRs; per-run log of tokens and cost; a hard cap of tokens and rounds per run; a budget alert at the provider.",
                  "OpenTelemetry to Application Insights or Grafana; evaluations in CI on every prompt or model change; cost dashboard by user, repository and agent; global kill switch.",
                  "Manual spot checks (does not scale); provider dashboards only (no per-agent view).",
                  "A runaway loop is the real cost risk. Caps and evaluations are worth more than any price negotiation.")
    s += category("Autonomy and guardrails", "What may agents do on their own?",
                  "Comment and push test files to a new branch. Nothing else.",
                  "Add: open documentation and dependency PRs, comment on issues. Still never merge, deploy or delete.",
                  "Allow merge on green CI (rejected for now); read-only agents only.",
                  "Guarantees are enforced in code (path allow-lists, absent tools, branch protection), not in prompts.")
    s += category("Prompts and change management", "How do we change agent behaviour safely?",
                  "Prompts as markdown files in the repository, changed by pull request.",
                  "Same, plus a CI job that runs the evaluation set and blocks a prompt change that lowers the score.",
                  "Prompts edited in a portal (no history, no review).",
                  "Prompts are code: versioned, reviewed and tested.")
    s.append(Spacer(1, 10))

    # ------------------------------------------------------------ 5 Implementation plan
    s += [P("5. Step-by-step implementation plan", "h1"),
          P("Eight phases. Each says what to do, why it matters, what you have at the end and how you know it is done. "
            "Times are for one engineer who already knows Python and Git; two engineers cut elapsed time by 30 to 40 percent, not by half. "
            "Phases 0 to 3 are the MVP; phases 4 onwards are the long term."),
          table([
              ["Phase", "Result", "Time", "Cumulative", "Stage"],
              ["0", "Decisions, accounts and budget", "2 to 3 days", "3 days", "MVP"],
              ["1", "Skeleton: one agent, one model, audit", "1 week", "about 1.5 weeks", "MVP"],
              ["2", "Tests workflow with GitHub in and out", "2 weeks", "about 3.5 weeks", "MVP"],
              ["3", "Code review and documentation agents", "1 to 2 weeks", "about 5 weeks", "MVP"],
              ["4", "Shared backend and Teams bot", "2 weeks", "about 7 weeks", "Long term"],
              ["5", "VS Code extension", "2 weeks", "about 9 weeks", "Long term"],
              ["6", "Logs and database agents", "2 weeks", "about 11 weeks", "Long term"],
              ["7", "Product owner and images", "1 week", "about 12 weeks", "Long term"],
              ["8", "Production readiness (runs in parallel from phase 2)", "2 weeks", "about 12 weeks", "Both"],
          ], [14, 74, 26, 30, 26], bold_first=False),
          Spacer(1, 12)]
    s += phase("Phase 0", "Decisions, accounts and budget",
               "Remove every waiting-for-permission blocker before building, and fix how success will be measured.",
               [("Choose the model provider (Azure OpenAI for EU residency, otherwise Anthropic or OpenAI direct)", "The provider decides contracts, regions and how keys are issued; it takes days to obtain access"),
                ("Create a GitHub App for the organisation with only contents, pull requests, issues, checks and actions access, and no administration or merge permission", "A narrow identity limits the damage of a bug or a leaked key"),
                ("Install the App on two or three pilot repositories with existing tests and a stable pipeline", "A small scope keeps cost and risk low and gives clean measurements"),
                ("Set a budget with alerts at the provider and store keys in a secret manager", "Cost surprises are the most common way pilots get cancelled"),
                ("Collect about 20 real past pull requests with known outcomes", "This is the evaluation set used to compare models and prompts in every later phase")],
               "GitHub App installed on the pilot, keys in secrets, a budget with alerts, 20 evaluation cases in the repository.",
               "A test call to the model succeeds from a GitHub Actions job and the App can comment on a pilot PR.",
               "2 to 3 days")
    s += phase("Phase 1", "Skeleton: one agent, one model, audit",
               "A minimal runnable core that every later agent will reuse: model access, a request format, and a per-run audit record.",
               [("Create the repository layout: agents, workflows, tools, models, security, audit, instructions (prompts as markdown), evals, tests", "A fixed layout lets a second engineer find things and a reviewer change a prompt without touching code"),
                ("Write a model factory that returns a chat client for the roles <i>strong</i> and <i>fast</i> from environment variables", "Switching provider becomes configuration; it also enables a fallback model"),
                ("Define one request format: agent name, source, reply target, input text", "All entry points can then send the same thing, so agents never depend on where a request came from"),
                ("Implement the documentation agent as the first agent, because it is low risk", "It proves the loop (request, model, answer) before any dangerous tool is added"),
                ("Write an audit record per run: user, agent, model, tokens in and out, cost, duration, result, links", "Without it you cannot control cost or debug a bad answer")],
               "A command-line run of the documentation agent that prints an answer and writes an audit line with cost.",
               "Ten runs give sensible answers and the audit shows tokens and cost for each.",
               "1 week")
    s += phase("Phase 2", "Tests workflow with GitHub as input and output",
               "Build the yellow box of Figure 1 end to end and trigger it from a pull request.",
               [("Create the six nodes: review code, generate tests, review tests, execute tests (plain code), review results, post comment (plain code)", "Two nodes are plain code on purpose: running tests and posting results must be deterministic"),
                ("Wire the graph with two loops: review tests back to generate, and review results back to generate", "The reviewers are what turn raw model output into trustworthy tests"),
                ("Cap the loops: at most 3 generate-and-review rounds and 2 run-and-fix rounds, plus a token cap per run (for example 300,000)", "Stops runaway cost; when exhausted the workflow reports what is missing instead of continuing"),
                ("Implement test execution by dispatching a workflow in the repository and waiting for the result", "Customer code runs in its normal CI, in an isolated runner, never in our service"),
                ("Allow writes only to test paths and only to a new branch; post one summary comment", "Enforces in code that agents cannot touch production code or protected branches"),
                ("Add the trigger: an Actions workflow that reacts to a <b>/ia tests</b> comment from a user with write access", "On-demand triggering keeps cost proportional to use and avoids running on untrusted fork content")],
               "Commenting /ia tests on a pilot PR produces a branch with tests and a summary comment.",
               "On 10 of the 20 evaluation cases, at least 7 produce tests that pass and a reviewer finds at most 2 with trivial assertions.",
               "2 weeks")
    s += phase("Phase 3", "Code review and documentation agents",
               "Add two more agents that reuse the same entry and output, and tune them for low noise.",
               [("Implement the code-review agent on the PR diff, with the repository's style guides as context", "Gives the team a first review in minutes; shows value without extra setup"),
                ("Post one review with at most 10 comments, each tagged bug, security, maintainability or style", "Too many comments get ignored; a cap forces the agent to prioritise"),
                ("Track accepted versus dismissed comments", "This is the main quality signal and decides whether to continue"),
                ("Make the documentation agent open a separate PR on merge to main (changelog, README, API docs)", "A PR keeps a human in the loop and never edits the main branch directly")],
               "Review comments and documentation PRs on the pilot repositories.",
               "At least 50 percent of review comments are accepted or resolved, and documentation PRs need under 10 minutes of editing.",
               "1 to 2 weeks")
    s += phase("Phase 4", "Shared backend and Teams bot",
               "Move from per-job runs to one always-available service and add the second entry point.",
               [("Package the agents as a container exposing <b>/v1/run</b> and <b>/api/messages</b> and deploy it to Azure Container Apps", "One place to authenticate, rate-limit, log and update, instead of logic spread across workflows"),
                ("Add PostgreSQL for audit and state and verify GitHub webhook signatures", "Persistent audit survives restarts; signature checks stop forged events"),
                ("Register an Azure Bot (single-tenant) and publish the Teams app package to the company catalogue", "The bot is free and gives chat and channel access to every agent"),
                ("Reply instantly with a progress message and send the result later as a proactive message with an adaptive card", "Teams drops replies after about 15 seconds; workflows take minutes"),
                ("Map Teams users to GitHub users and check the user's permission on every request", "Prevents the agent from becoming a way around repository permissions"),
                ("Switch the GitHub workflow to call the backend instead of running the agent in the job", "Same behaviour, now with shared audit and no cold start")],
               "A running service used from Teams and from GitHub, with shared audit and cost data.",
               "A developer asks in Teams to review PR 231 and receives the result with a link to the GitHub comment.",
               "2 weeks")
    s += phase("Phase 5", "VS Code extension",
               "Bring the agents into the editor and settle the output that the diagram leaves as \"????\".",
               [("Generate a chat-participant extension with the standard VS Code tooling", "A chat participant is the least code for a native-feeling experience"),
                ("Sign in with the organisation's Microsoft account through the editor's authentication API and send the token to the backend", "Reuses company identity; no separate credentials"),
                ("Send the open file, selection, branch and remote with each request", "Gives the agent the context the developer is looking at"),
                ("Stream the answer and show proposed tests or docs as a diff the user must accept", "Defines the VS Code output and keeps writes explicit"),
                ("Distribute through a private marketplace or an internal .vsix; evaluate exposing the same agents as an MCP server", "An MCP server could replace the extension entirely for compatible clients")],
               "An extension where selecting a function and asking for tests shows an acceptable diff.",
               "Five pilot developers use it for a week and the acceptance rate of diffs is recorded.",
               "2 weeks")
    s += phase("Phase 6", "Logs and database agents",
               "Add the agents that touch sensitive data only after identity, masking and audit exist.",
               [("Connect the log source with a read-only service account limited to chosen environments", "Prevents an agent from reading or changing more than needed"),
                ("Mask emails, tokens, account numbers, IPs and names before anything reaches the model", "Keeps personal data and secrets away from the provider"),
                ("Give the log agent aggregates and a sample, not raw logs", "Cuts cost and exposure at once"),
                ("Give the database agent a read replica and a read-only user; pass every generated query through a plain-code validator (SELECT only, table allow-list, row limit, time limit)", "The model proposes, code decides; an injected instruction cannot write or exfiltrate"),
                ("Write automated tests that try forbidden actions and must always fail", "Proves the guardrails and protects against regressions")],
               "Log-analysis and database agents available in Teams, with masking and validators.",
               "The forbidden-action test suite passes in CI and a pilot incident is diagnosed correctly from logs.",
               "2 weeks")
    s += phase("Phase 7", "Product owner and images",
               "Add the lowest-return agents last.",
               [("Implement the product-owner agent: stories, acceptance criteria, open questions, duplicates, posted as a comment or a draft issue", "Never creates final issues; the product owner decides"),
                ("Generate diagrams as Mermaid text and render them; use an image model only for illustrations", "Text diagrams are versionable and accurate; image models invent boxes and arrows"),
                ("Validate quality with the product owner before general use", "This is the most subjective agent; trust must be earned")],
               "Both agents available behind the same API.",
               "At least half of the generated stories are accepted without substantial changes.",
               "1 week")
    s += phase("Phase 8", "Production readiness (in parallel from phase 2)",
               "Make the platform operable, measurable and safe to open to more teams.",
               [("Run the evaluation set in CI on every prompt or model change and keep the score history", "Prevents silent quality drops when a model or prompt changes"),
                ("Send telemetry with OpenTelemetry and build a cost dashboard by user, repository and agent", "Shows which agent is worth its cost"),
                ("Add a global kill switch and a per-user daily limit", "Lets you stop everything in a minute"),
                ("Sign container images and require manual approval to deploy to production", "Protects the supply chain of the platform itself"),
                ("Write a short user guide, name an owner and open a support channel in Teams", "Adoption depends on knowing what to ask and whom to tell about a bad result"),
                ("Plan for model retirement: pinned versions, a fallback model and a one-day swap procedure", "Providers retire models every few months")],
               "Dashboards, alerts, runbook, kill switch and a documented support path.",
               "A model swap and a full shutdown are both rehearsed successfully.",
               "2 weeks")
    s.append(Spacer(1, 6))

    # ------------------------------------------------------------ 6 Cost
    s += [P("6. Cost comparison", "h1"),
          cost_chart(), Spacer(1, 4),
          P("Figure 2. Monthly cost ranges. Commercial figures use list prices from the vendor pages checked on 10 November 2026; "
            "consumption-based ones rest on usage assumptions that have not been measured.", "note"),
          P("Custom platform: monthly cost by team size", "h2"),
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
          Spacer(1, 16)]

    # ------------------------------------------------------------ 7 Hosting
    s += [P("7. Hosting alternatives in detail", "h1"),
          P("The backend is one container that receives webhooks and messages, runs jobs of several minutes, and stores audit data. It needs no GPU "
            "(unless models are self-hosted) and little CPU. Monthly figures are for about 20 developers."),
          table([
              ["Option", "Effort", "Cost", "Scales to zero", "Best fit", "Weak fit"],
              ["Azure Container Apps", "Low", "5 to 35 USD", "Yes", "Microsoft shops: Teams, Entra ID and Key Vault are native", "Companies without Azure"],
              ["Azure Functions", "Medium", "0 to 10 USD", "Yes", "Webhook front door", "Multi-minute workflows"],
              ["AKS / Kubernetes", "High", "70+ USD", "No", "A cluster and platform team already exist", "A single small service"],
              ["AWS App Runner / Fargate", "Low to medium", "15 to 40 USD", "Nearly", "AWS shops", "Teams and Entra ID integration is less direct"],
              ["Google Cloud Run", "Low", "5 to 30 USD", "Yes", "Simplest container hosting", "Microsoft identity"],
              ["VPS with Docker Compose", "Low to medium", "5 to 15 EUR", "No", "Cheapest; pilots; EU data", "High availability, patching and backups are ours"],
              ["On-premise", "Medium to high", "Existing hardware", "No", "Code cannot leave the company", "Teams and GitHub.com need inbound access (tunnel or proxy)"],
              ["GitHub Actions as backend", "Low", "Actions minutes", "n/a", "GitHub-only agents; proof of concept", "No Teams or VS Code entry"],
          ], [33, 20, 22, 18, 41, 36]),
          Spacer(1, 6),
          P("Proposal by situation", "h2"),
          table([
              ["Situation", "Recommended hosting", "Because"],
              ["MVP or proof of concept", "GitHub Actions as backend", "No infrastructure; secrets in GitHub; code and tests already there"],
              ["Microsoft environment (Azure, Teams, Entra ID)", "Azure Container Apps", "Native identity, bot, secrets; scales to near zero"],
              ["Cheapest pilot with EU data", "VPS with Docker Compose", "A few euros a month; move to a managed service later"],
              ["Company on AWS or GCP", "App Runner or Fargate / Cloud Run", "Stay in the existing cloud; register the Teams bot separately"],
              ["A Kubernetes platform already exists", "One more deployment in that cluster", "No new platform to operate"],
              ["Code must not leave the company", "On-premise with self-hosted models and self-hosted runners", "Nothing leaves; GitHub Enterprise Server removes inbound access issues"],
          ], [56, 54, 60]),
          Spacer(1, 6),
          P("To keep migration cheap: one container configured by environment variables, cloud SDK calls behind small interfaces, plain PostgreSQL, and the job queue behind an interface (in-memory first, managed later). Moving hosting then takes about a day."),
          PageBreak()]

    # ------------------------------------------------------------ 8 Models
    s += [P("8. Model alternatives in detail", "h1"),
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
          callout("Proposal",
                  "<b>MVP:</b> profile A if data must stay in the EU, otherwise profile B. <b>Long term:</b> profile E, deciding per agent from the evaluation scores, "
                  "with a fallback model from the other provider. Profile F only for repositories that cannot leave the company.", "green"),
          Spacer(1, 6),
          P("How to run the evaluation", "h2"),
          table([
              ["Agent", "Objective score", "Human score"],
              ["Generate tests", "Compile, pass, coverage gained, mutants caught", "Do they test something useful?"],
              ["Review code", "Known bugs found, false positives", "Would the comment be resolved?"],
              ["Documentation", "Code examples run, links valid", "Clarity"],
              ["Logs", "Root cause found on cases with a known answer", "Conciseness"],
              ["Database", "Same rows as the correct hand-written query", "n/a"],
          ], [40, 80, 50]),
          P("Cost levers: two tiers (30 to 60 percent), prompt caching (up to 80 to 90 percent on the fixed part of a prompt), trimming context to the diff "
            "and related functions (30 to 70 percent), and batch APIs for non-urgent work (about 50 percent). Pin exact model versions and keep a fallback model "
            "from another provider, because vendors retire models every few months. Diagrams are generated as Mermaid or PlantUML text and rendered; "
            "image models are reserved for illustrations (about 0.04 to 0.17 USD each)."),
          PageBreak()]

    # ------------------------------------------------------------ 9 Risks
    s += [P("9. Risks and mitigations", "h1"),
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

    # ------------------------------------------------------------ 10 Conclusion
    s += [P("10. Conclusion: MVP / PoC and long term", "h1"),
          P("The decision splits cleanly by horizon. A proof of concept should answer one question cheaply: <i>do our developers keep and use what the "
            "agents produce?</i> A long-term platform should answer a different one: <i>can we serve three entry points and several agents safely, at a "
            "predictable cost, with data and workflow under our control?</i> Different options fit each question."),
          P("10.1 For the MVP / proof of concept: Option E, agents inside GitHub Actions", "h2"),
          callout("Recommendation",
                  "Run the tests-generator and code-review workflows with Microsoft Agent Framework (Python) inside GitHub Actions, "
                  "triggered by <b>/ia tests</b> and <b>/ia review</b> comments on pull requests, on two or three pilot repositories, "
                  "with one strong and one light model.", "green"),
          Spacer(1, 4)]
    s += bullets([
        "<b>Why this option.</b> It needs no hosting, no bot registration and no extension. Secrets stay in GitHub. Tests already run where the code runs. "
        "It exercises the part of the architecture that carries most of the value: the workflow with its review loops.",
        "<b>What is built.</b> Phases 0 to 3 of section 5: the six-step workflow, a code-review agent, a GitHub App with minimal permissions and no merge right, "
        "an evaluation set of about 20 real PRs, and per-run cost logging.",
        "<b>What is deliberately left out.</b> Teams, VS Code, logs, database and product-owner agents, and any shared backend.",
        "<b>Time and cost.</b> About 4 to 6 weeks for one engineer; about 15 to 40 USD a month for five developers, mostly tokens, with Actions minutes inside the included allowance.",
        "<b>Why not buy instead.</b> GitHub Copilot would be live in days, but costs 630 to 1,005 USD a month for 20 developers and cannot "
        "reproduce the fixed loop or the later Teams, logs and database agents. It is a sensible control: run it on the same pilot PRs and compare.",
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
          P("10.2 For the long term: Option F, a shared backend, with Option G only if data rules require it", "h2"),
          callout("Recommendation",
                  "Build the architecture of Figure 1 as a single container on <b>Azure Container Apps</b> with PostgreSQL for audit and state, "
                  "two model tiers behind a provider-neutral layer, and Teams and VS Code added as entry points. Add agents in phases, "
                  "from lowest to highest risk.", "green"),
          Spacer(1, 4)]
    s += bullets([
        "<b>Why this option.</b> It is the only one that covers all three entry points and every agent in the diagram, keeps the fixed test loop "
        "enforceable in code, and lets us run our own evaluations on whichever model we use. At about 125 to 150 USD a month for 20 developers it is also "
        "the cheapest option once the build effort is paid.",
        "<b>Models.</b> Start with GPT-5 and GPT-5 mini in the EU Data Zone if residency matters, or Sonnet 5.5 and Haiku 5.5 if not. Let the "
        "evaluation set decide per agent and re-run it whenever a model changes.",
        "<b>Self-hosted models (Option G)</b> only for repositories whose code cannot leave the company; keep it as a per-repository routing choice, not a second platform.",
        "<b>Order of work.</b> Phases 4 to 8 of section 5: shared backend and Teams; VS Code with an accept-or-reject diff; logs and database once masking, identity and the forbidden-action tests exist; product owner and images last.",
        "<b>Effort.</b> About 12 person-weeks including the MVP, then roughly one day a week of maintenance. A second maintainer from the start removes the key-person risk.",
    ])
    s += [Spacer(1, 4), P("Break-even against per-seat licences", "h3"),
          P("Building costs about 12 weeks of one engineer. Against GitHub Copilot the saving is roughly 500 to 850 USD a month at 20 developers, which pays back in two to "
            "four years on money alone. The stronger reason to build is control: Teams, VS Code and GitHub from one backend, our own audit and data rules, and the "
            "ability to change model in a day. <b>If the only need is pull-request review and test generation in GitHub for a small team, buying Copilot is the better choice</b>, "
            "and the long-term step should be dropped."),
          P("Decision path", "h3"),
          table([
              ["Step", "When", "Decision"],
              ["1. MVP (Option E)", "Weeks 0 to 6", "Run on 2 to 3 repositories; compare with GitHub Copilot on the same PRs"],
              ["2. Go or no-go review", "Week 6", "Thresholds met: build the shared backend. Not met: fix prompts, or buy a product"],
              ["3. Shared backend and Teams (Option F)", "Weeks 7 to 12", "Same agents, new hosting and entry points"],
              ["4. VS Code and sensitive-data agents", "Weeks 13 to 20", "Only after the security test suite passes"],
              ["5. Re-evaluation", "Every 6 months", "Repeat the build-versus-buy comparison; vendors ship this fast"],
          ], [56, 30, 84]),
          PageBreak()]

    # ------------------------------------------------------------ 11 Appendix
    s += [P("11. Appendix: assumptions and sources", "h1"),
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
        "No option was tested in a production tenant, cloud subscription or GitHub organisation.",
        "Consumption-based costs (Copilot Studio, GitHub Copilot agent sessions, GitLab credits) depend on usage assumptions that have not been measured.",
        "Prices were taken from vendor pages on 10 November 2026 and change often. Verify before committing a budget.",
        "Infrastructure figures are public list prices for pay-as-you-go use and vary by region, agreement and currency.",
        "Time estimates assume one engineer who already knows Python and Git.",
    ])
    s += [P("Sources", "h2")]
    s += bullets([
        "Project repository: <i>docs/plataforma</i> (implementation guide, costs, hosting, models, use cases, security) and <i>docs/ALTERNATIVAS.md</i> (commercial options).",
        "Azure OpenAI, Azure Container Apps, Azure Bot Service and Key Vault pricing pages (azure.microsoft.com).",
        "OpenAI API pricing (developers.openai.com) and Anthropic pricing (platform.claude.com).",
        "GitHub Copilot, Copilot Studio, Microsoft 365 Copilot and GitLab Duo pricing pages.",
        "Hetzner GPU server pricing for self-hosted estimates.",
        "Microsoft Agent Framework documentation and repository (github.com/microsoft/agent-framework).",
    ])
    doc.build(s)
    print(f"written {OUT}")


if __name__ == "__main__":
    build()

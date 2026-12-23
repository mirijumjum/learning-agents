"""Draws the figures of the manuals, in English and Spanish, as PNG files in docs/img.

    python docs/pdf/diagrams.py

Needs reportlab and pymupdf (pip install reportlab pymupdf) and the Calibri and Consolas fonts of Windows.
"""

from __future__ import annotations

import math
import tempfile
from pathlib import Path

import pymupdf
from reportlab.graphics import renderPDF
from reportlab.graphics.shapes import Drawing, Line, Polygon, Rect, String
from reportlab.lib import colors
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

IMG = Path(__file__).resolve().parents[1] / "img"
FONTS = Path("C:/Windows/Fonts")
pdfmetrics.registerFont(TTFont("Body", str(FONTS / "calibri.ttf")))
pdfmetrics.registerFont(TTFont("Body-Bold", str(FONTS / "calibrib.ttf")))
pdfmetrics.registerFont(TTFont("Mono", str(FONTS / "consola.ttf")))

INK = colors.HexColor("#14171F")
SLATE = colors.HexColor("#4B5563")
LINE = colors.HexColor("#9CA3AF")
BLUE, BLUE_BG = colors.HexColor("#2B4C7E"), colors.HexColor("#E3EAF4")
TEAL, TEAL_BG = colors.HexColor("#1F7A6D"), colors.HexColor("#DDF0E8")
CORAL, CORAL_BG = colors.HexColor("#E4572E"), colors.HexColor("#FBE4DC")
AMBER, AMBER_BG = colors.HexColor("#8A5A00"), colors.HexColor("#FBEBCB")
GREY_BG = colors.HexColor("#F3F4F6")
WHITE = colors.white


class Fig:
    """A drawing with its origin at the top left."""

    def __init__(self, w: int, h: int) -> None:
        self.w, self.h = w, h
        self.d = Drawing(w, h)
        self.d.add(Rect(0, 0, w, h, fillColor=WHITE, strokeColor=None))

    def _y(self, y: float) -> float:
        return self.h - y

    def text(self, x, y, s, size=11, bold=False, color=INK, anchor="start", mono=False):
        font = "Mono" if mono else ("Body-Bold" if bold else "Body")
        self.d.add(String(x, self._y(y), s, fontName=font, fontSize=size, fillColor=color, textAnchor=anchor))

    def box(self, x, y, w, h, title, lines=(), fill=BLUE_BG, stroke=BLUE, size=11, dashed=False, title_color=INK):
        self.d.add(Rect(x, self._y(y + h), w, h, rx=6, ry=6, fillColor=fill, strokeColor=stroke, strokeWidth=1.3,
                        strokeDashArray=[5, 3] if dashed else None))
        rows = []
        for t in simpleSplit(title, "Body-Bold", size, w - 14):
            rows.append((t, True))
        for ln in lines:
            for t in simpleSplit(ln, "Body", size - 1.5, w - 14):
                rows.append((t, False))
        lh = size + 3
        top = y + (h - lh * len(rows)) / 2 + size
        for i, (t, b) in enumerate(rows):
            self.text(x + w / 2, top + i * lh - 1, t, size if b else size - 1.5, b, title_color if b else SLATE, "middle")

    def zone(self, x, y, w, h, label, stroke=LINE, fill=GREY_BG):
        self.d.add(Rect(x, self._y(y + h), w, h, rx=8, ry=8, fillColor=fill, strokeColor=stroke, strokeWidth=1.2,
                        strokeDashArray=[6, 4]))
        self.text(x + 10, y + 16, label, 10.5, True, SLATE)

    def arrow(self, x1, y1, x2, y2, color=INK, width=1.6, dashed=False, head=7):
        self.d.add(Line(x1, self._y(y1), x2, self._y(y2), strokeColor=color, strokeWidth=width,
                        strokeDashArray=[5, 3] if dashed else None))
        ang = math.atan2(self._y(y2) - self._y(y1), x2 - x1)
        p = [x2, self._y(y2),
             x2 - head * math.cos(ang - 0.4), self._y(y2) - head * math.sin(ang - 0.4),
             x2 - head * math.cos(ang + 0.4), self._y(y2) - head * math.sin(ang + 0.4)]
        self.d.add(Polygon(p, fillColor=color, strokeColor=color, strokeWidth=0.5))

    def label(self, x, y, s, size=9.5, color=INK, anchor="middle", mono=False, bg=True):
        font = "Mono" if mono else "Body"
        wd = pdfmetrics.stringWidth(s, font, size) + 8
        if bg:
            lx = x - wd / 2 if anchor == "middle" else x - 4
            self.d.add(Rect(lx, self._y(y + 4), wd, size + 5, fillColor=WHITE, strokeColor=None))
        self.text(x, y, s, size, False, color, anchor, mono)

    def save(self, name: str, scale: float = 2.6, out_dir: Path | None = None) -> Path:
        target = out_dir or IMG
        target.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory() as tmp:
            pdf = Path(tmp) / "d.pdf"
            renderPDF.drawToFile(self.d, str(pdf))
            doc = pymupdf.open(str(pdf))
            out = target / f"{name}.png"
            doc[0].get_pixmap(matrix=pymupdf.Matrix(scale, scale)).save(str(out))
            doc.close()
        return out


TEXT = {
    "en": {
        "sources": ("Sources", ["ERP, databases,", "files, APIs"]),
        "connection": ("Data Connection", ["connectors and", "syncs"]),
        "ontology": ("Ontology", ["objects, links", "and actions"]),
        "apps": "Applications",
        "aip": "AIP: ARTIFICIAL INTELLIGENCE ON TOP OF THE DATA",
        "proxy": ("LLM proxy", ["OpenAI and Anthropic", "compatible API"]),
        "catalog": ["models and RIDs"],
        "logic": ["functions with LLMs"],
        "studio": ["agents"],
        "assist": ["help inside", "the platform"],
        "uses": "uses the Ontology",
        "external": ("External systems", ["the DevFactory server", "REST API + token"]),
        "common": ("Shared platform", ["Control Panel (administration), Developer Console (applications and tokens),",
                                       "Resource Management (usage), permissions, lineage and auditing in every piece"]),
        "pcs": "DEVELOPERS' PCS", "lan": "LOCAL SERVER", "out": "OUTSIDE",
        "ext": "extension",
        "caddy": ["HTTPS, port 443"], "api": ["the agents", "holds the credentials"],
        "local": ("Local model", ["Ollama, vLLM..."]), "account": ("Company account", ["who you are"]),
        "runner": ("GitHub Actions runner", ["optional"]),
        "foundry": ["models (AIP)"], "github": ["pull requests", "Actions"],
        "arch_note": ["The models come from Palantir or from the local model: DEVFACTORY_MODE decides.",
                      "Only Caddy accepts connections from the network. The server and the runner only go out, over HTTPS."],
        "cols": ["Extension", "Browser", "Company account", "DevFactory", "Models"],
        "steps": ["1  open the sign-in page", "2  the developer signs in", "3  one-time code (127.0.0.1)",
                  "4  code + PKCE verifier", "5  identity token", "6  request + identity token",
                  "7  the keys to check its signature", "8  call with the server's credentials", "9  answer or proposal"],
        "sign_note": "The identity token only says who the developer is. The models' credentials never leave the server.",
    },
    "es": {
        "sources": ("Fuentes", ["ERP, bases de datos,", "ficheros, APIs"]),
        "connection": ("Data Connection", ["conectores y", "sincronizaciones"]),
        "ontology": ("Ontología", ["objetos, enlaces", "y acciones"]),
        "apps": "Aplicaciones",
        "aip": "AIP: INTELIGENCIA ARTIFICIAL SOBRE LOS DATOS",
        "proxy": ("Proxy LLM", ["API como OpenAI", "y Anthropic"]),
        "catalog": ["modelos y RID"],
        "logic": ["funciones con LLM"],
        "studio": ["agentes"],
        "assist": ["ayuda en la", "plataforma"],
        "uses": "usa la Ontología",
        "external": ("Sistemas externos", ["el servidor DevFactory", "API REST + token"]),
        "common": ("Plataforma común", ["Control Panel (administración), Developer Console (aplicaciones y tokens),",
                                        "Resource Management (consumo), permisos, linaje y auditoría en todas las piezas"]),
        "pcs": "PC DE LOS DESARROLLADORES", "lan": "SERVIDOR LOCAL", "out": "FUERA",
        "ext": "extensión",
        "caddy": ["HTTPS, puerto 443"], "api": ["los agentes", "guarda las credenciales"],
        "local": ("Modelo local", ["Ollama, vLLM..."]), "account": ("Cuenta de empresa", ["quién eres"]),
        "runner": ("Runner de GitHub Actions", ["opcional"]),
        "foundry": ["modelos (AIP)"], "github": ["pull requests", "Actions"],
        "arch_note": ["Los modelos son los de Palantir o el modelo local: lo decide DEVFACTORY_MODE.",
                      "Solo Caddy acepta conexiones de la red. El servidor y el runner solo salen, por HTTPS."],
        "cols": ["Extensión", "Navegador", "Cuenta de empresa", "DevFactory", "Modelos"],
        "steps": ["1  abre la página de inicio de sesión", "2  el desarrollador entra", "3  código de un solo uso (127.0.0.1)",
                  "4  código + verificador PKCE", "5  token de identidad", "6  petición + token de identidad",
                  "7  las claves para comprobar su firma", "8  llamada con las credenciales del servidor", "9  respuesta o propuesta"],
        "sign_note": "El token de identidad solo dice quién es la persona. Las credenciales de los modelos no salen del servidor.",
    },
}


def foundry_parts(lang: str) -> Path:
    t = TEXT[lang]
    f = Fig(780, 350)
    f.box(14, 14, 118, 80, *t["sources"], GREY_BG, LINE, 10.5)
    f.box(156, 14, 128, 80, *t["connection"], BLUE_BG, BLUE, 10.5)
    f.box(308, 14, 150, 80, "Pipelines", ["Pipeline Builder", "Code Repositories", "(Python, SQL, Java)"], BLUE_BG, BLUE, 10.5)
    f.box(482, 14, 140, 80, *t["ontology"], TEAL_BG, TEAL, 10.5)
    f.box(646, 14, 120, 80, t["apps"], ["Workshop, Slate,", "OSDK"], TEAL_BG, TEAL, 10.5)
    for x1, x2 in ((132, 156), (284, 308), (458, 482), (622, 646)):
        f.arrow(x1, 54, x2, 54)
    f.zone(156, 124, 610, 120, t["aip"])
    parts = [t["proxy"], ("Model Catalog", t["catalog"]), ("AIP Logic", t["logic"]), ("Agent Studio", t["studio"]),
             ("AIP Assist", t["assist"])]
    for i, (name, lines) in enumerate(parts):
        f.box(168 + i * 118, 150, 108, 76, name, lines, CORAL_BG if i == 0 else AMBER_BG, CORAL if i == 0 else AMBER, 10.5)
    f.arrow(552, 150, 552, 94, AMBER, dashed=True)
    f.label(552, 113, t["uses"], 9, AMBER)
    f.box(14, 150, 118, 76, *t["external"], GREY_BG, LINE, 10.5)
    f.arrow(132, 188, 168, 188, CORAL)
    f.box(14, 270, 752, 60, *t["common"], GREY_BG, LINE, 11)
    return f.save(f"foundry-parts-{lang}")


def architecture(lang: str) -> Path:
    t = TEXT[lang]
    f = Fig(800, 346)
    f.zone(14, 14, 200, 270, t["pcs"])
    f.zone(262, 14, 316, 270, t["lan"])
    f.zone(626, 14, 160, 270, t["out"])
    f.box(32, 56, 164, 66, "VS Code", [t["ext"]], BLUE_BG, BLUE)
    f.box(32, 156, 164, 66, "Visual Studio", [t["ext"]], BLUE_BG, BLUE)
    f.box(278, 100, 110, 66, "Caddy", t["caddy"], GREY_BG, LINE)
    f.box(418, 100, 146, 66, "DevFactory", t["api"], TEAL_BG, TEAL)
    f.box(418, 204, 146, 62, *t["runner"], AMBER_BG, AMBER)
    f.box(418, 28, 146, 46, *t["local"], CORAL_BG, CORAL)
    f.box(644, 36, 124, 50, *t["account"], BLUE_BG, BLUE)
    f.box(644, 112, 124, 54, "Palantir Foundry", t["foundry"], CORAL_BG, CORAL)
    f.box(644, 204, 124, 62, "GitHub", t["github"], GREY_BG, LINE)
    f.arrow(196, 89, 278, 124, BLUE)
    f.arrow(196, 189, 278, 144, BLUE)
    f.label(238, 82, "HTTPS", 9.5, BLUE)
    f.arrow(388, 133, 418, 133)
    f.arrow(491, 100, 491, 74, CORAL)
    f.arrow(564, 112, 644, 70, BLUE)
    f.arrow(564, 142, 644, 142, CORAL)
    f.label(602, 132, "HTTPS", 9.5, CORAL)
    f.arrow(491, 204, 491, 166, AMBER)
    f.arrow(564, 235, 644, 235, AMBER)
    f.label(602, 225, "HTTPS", 9.5, AMBER)
    for i, line in enumerate(t["arch_note"]):
        f.text(400, 308 + i * 18, line, 10.5, False, SLATE, "middle")
    return f.save(f"architecture-{lang}")


def sign_in(lang: str) -> Path:
    t = TEXT[lang]
    f = Fig(960, 380)
    xs = [80, 280, 480, 680, 880]
    styles = [(BLUE_BG, BLUE), (GREY_BG, LINE), (AMBER_BG, AMBER), (TEAL_BG, TEAL), (CORAL_BG, CORAL)]
    for name, x, (fill, stroke) in zip(t["cols"], xs, styles):
        f.box(x - 60, 12, 120, 34, name, (), fill, stroke, 11)
        f.d.add(Line(x, f._y(46), x, f._y(346), strokeColor=LINE, strokeWidth=1, strokeDashArray=[4, 4]))
    route = [(0, 1, BLUE), (1, 2, LINE), (1, 0, LINE), (0, 2, BLUE), (2, 0, AMBER), (0, 3, BLUE), (3, 2, TEAL), (3, 4, TEAL), (3, 0, TEAL)]
    for i, ((a, b, color), text) in enumerate(zip(route, t["steps"])):
        y = 76 + i * 32
        f.arrow(xs[a], y, xs[b], y, color, 1.5, dashed=b < a and a != 3)
        f.label((xs[a] + xs[b]) / 2, y - 6, text, 9.5)
    f.text(480, 370, t["sign_note"], 10.5, False, SLATE, "middle")
    return f.save(f"sign-in-{lang}")


if __name__ == "__main__":
    for lang in TEXT:
        for figure in (foundry_parts, architecture, sign_in):
            print(figure(lang))

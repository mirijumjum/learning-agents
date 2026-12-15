"""Genera los diagramas de los dos documentos como PNG en ./img (fuente unica para el .md y el PDF).

Uso:  python diagramas.py
Necesita: pip install reportlab pymupdf   (fuente Calibri de Windows)
"""

from __future__ import annotations

import math
import tempfile
from pathlib import Path

import fitz
from reportlab.graphics import renderPDF
from reportlab.graphics.shapes import Drawing, Line, Polygon, Rect, String
from reportlab.lib import colors
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

HERE = Path(__file__).parent
IMG = HERE / "img"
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
    """Dibuja con el origen arriba a la izquierda (mas comodo que el de reportlab)."""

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
            doc = fitz.open(str(pdf))
            out = target / f"{name}.png"
            doc[0].get_pixmap(matrix=fitz.Matrix(scale, scale)).save(str(out))
            doc.close()
        return out


# --- Documento 1: Palantir Foundry -------------------------------------------------------------------


def fig_capas() -> Path:
    f = Fig(780, 400)
    f.text(390, 24, "Figura 1. Las piezas de Palantir Foundry", 14, True, INK, "middle")
    f.box(14, 64, 118, 80, "Fuentes", ["ERP, bases de datos,", "ficheros, APIs"], GREY_BG, LINE, 10.5)
    f.box(156, 64, 128, 80, "Data Connection", ["conectores y", "sincronizaciones"], BLUE_BG, BLUE, 10.5)
    f.box(308, 64, 150, 80, "Pipelines", ["Pipeline Builder (visual)", "Code Repositories", "(Python, SQL, Java)"], BLUE_BG, BLUE, 10.5)
    f.box(482, 64, 140, 80, "Ontología", ["objetos, enlaces", "y acciones"], TEAL_BG, TEAL, 10.5)
    f.box(646, 64, 120, 80, "Aplicaciones", ["Workshop, Slate,", "OSDK"], TEAL_BG, TEAL, 10.5)
    for x1, x2 in ((132, 156), (284, 308), (458, 482), (622, 646)):
        f.arrow(x1, 104, x2, 104)
    f.zone(156, 170, 610, 120, "AIP: INTELIGENCIA ARTIFICIAL SOBRE LOS DATOS")
    names = [("Proxy LLM", ["API como OpenAI", "y Anthropic"]), ("Model Catalog", ["modelos y RID"]),
             ("AIP Logic", ["funciones con LLM"]), ("Agent Studio", ["agentes"]), ("AIP Assist", ["ayuda en la", "plataforma"])]
    for i, (name, lines) in enumerate(names):
        f.box(168 + i * 118, 196, 108, 76, name, lines, CORAL_BG if i == 0 else AMBER_BG, CORAL if i == 0 else AMBER, 10.5)
    f.arrow(552, 196, 552, 144, AMBER, dashed=True)
    f.label(552, 160, "usa la Ontología", 9, AMBER)
    f.box(14, 196, 118, 76, "Sistemas externos", ["nuestro orquestador", "API REST + token"], GREY_BG, LINE, 10.5)
    f.arrow(132, 234, 168, 234, CORAL)
    f.box(14, 312, 752, 56, "Plataforma común", ["Control Panel (administración), Developer Console (aplicaciones y tokens),",
          "Resource Management (consumo), permisos, linaje y auditoría en todas las piezas"], GREY_BG, LINE, 11)
    return f.save("f1-capas")


def fig_ejemplo() -> Path:
    f = Fig(800, 360)
    f.text(400, 24, "Figura 2. Ejemplo: revisión automática de un pull request con un modelo de Foundry", 14, True, INK, "middle")
    f.zone(14, 44, 230, 290, "GITHUB")
    f.zone(282, 44, 250, 290, "RED LOCAL (servidor)")
    f.zone(570, 44, 216, 290, "PALANTIR FOUNDRY")
    f.box(32, 84, 194, 60, "Pull request", ["abierto por un desarrollador"], GREY_BG, LINE)
    f.box(32, 236, 194, 60, "Comentario de revisión", ["en el mismo pull request"], GREY_BG, LINE)
    f.box(300, 84, 214, 60, "Runner de GitHub Actions", ["recoge el trabajo"], AMBER_BG, AMBER)
    f.box(300, 236, 214, 60, "Orquestador de agentes", ["revisor, autor de tests"], TEAL_BG, TEAL)
    f.box(588, 236, 180, 60, "Proxy LLM de AIP", ["modelo elegido por RID"], CORAL_BG, CORAL)
    f.box(588, 110, 180, 60, "Gobierno de AIP", ["retención cero, límites,", "consumo y auditoría"], CORAL_BG, CORAL, 10.5)
    f.arrow(300, 104, 226, 104, AMBER)
    f.label(263, 96, "1", 10, AMBER)
    f.arrow(380, 144, 380, 236, AMBER)
    f.label(380, 186, "2  diff + contexto", 9.5, AMBER)
    f.arrow(514, 256, 588, 256, CORAL)
    f.label(551, 248, "3  prompts", 9.5, CORAL)
    f.arrow(588, 280, 514, 280, CORAL, dashed=True)
    f.label(551, 288, "4  respuesta", 9.5, CORAL)
    f.arrow(440, 236, 440, 144, TEAL, dashed=True)
    f.label(440, 176, "5  comentarios", 9.5, TEAL)
    f.arrow(300, 124, 226, 256, AMBER)
    f.label(262, 196, "6", 10, AMBER)
    f.arrow(678, 236, 678, 170, CORAL, dashed=True)
    f.text(14, 352, "1 el runner sale a buscar el trabajo · 2-5 el orquestador consulta el modelo · 6 el runner publica la revisión con gh", 10, False, SLATE)
    return f.save("f1-ejemplo")


# --- Documento 2: extensiones ------------------------------------------------------------------------


def fig_arquitectura_ext() -> Path:
    f = Fig(800, 420)
    f.text(400, 24, "Figura 1. Arquitectura: las extensiones hablan con GitHub, no con el servidor", 14, True, INK, "middle")
    f.zone(14, 44, 180, 350, "PC DEL DESARROLLADOR")
    f.zone(224, 44, 200, 350, "GITHUB")
    f.zone(454, 44, 180, 350, "RED LOCAL: SERVIDOR")
    f.zone(664, 44, 122, 350, "FOUNDRY")
    f.box(28, 90, 152, 60, "Extensión VS Code", ["TypeScript"], BLUE_BG, BLUE)
    f.box(28, 190, 152, 60, "Extensión Visual Studio", ["C#, .NET 8"], BLUE_BG, BLUE)
    f.box(238, 90, 172, 60, "API REST de GitHub", ["workflow_dispatch"], GREY_BG, LINE)
    f.box(238, 190, 172, 60, "Cola de Actions", ["etiqueta devfactory"], GREY_BG, LINE)
    f.box(238, 300, 172, 60, "Rama + pull request", ["o comentarios"], GREY_BG, LINE)
    f.box(468, 190, 152, 60, "Runner autoalojado", ["usuario ghrunner"], AMBER_BG, AMBER)
    f.box(468, 300, 152, 60, "Orquestador", ["agentes, API HTTP"], TEAL_BG, TEAL)
    f.box(676, 300, 98, 60, "Proxy LLM", ["AIP"], CORAL_BG, CORAL)
    f.arrow(180, 120, 238, 120, BLUE)
    f.arrow(180, 214, 238, 126, BLUE)
    f.label(209, 106, "1", 10, BLUE)
    f.arrow(324, 150, 324, 190, LINE)
    f.arrow(468, 214, 410, 214, AMBER)
    f.label(439, 206, "2", 10, AMBER)
    f.arrow(544, 250, 544, 300, AMBER)
    f.label(544, 276, "3", 10, AMBER)
    f.arrow(620, 330, 676, 330, CORAL)
    f.label(648, 322, "4", 10, CORAL)
    f.arrow(468, 236, 410, 318, AMBER)
    f.label(439, 270, "5", 10, AMBER)
    f.arrow(238, 336, 104, 250, BLUE, dashed=True)
    f.label(170, 300, "6", 10, BLUE)
    f.text(14, 412, "1 pedir · 2 el runner recoge (solo salida) · 3 llama al orquestador · 4 el modelo · 5 crea la rama y el PR · 6 la extensión lo muestra", 9.5, False, SLATE)
    return f.save("f2-arquitectura")


def fig_secuencia_ext() -> Path:
    f = Fig(800, 450)
    f.text(400, 24, "Figura 2. Una petición desde el IDE, mensaje a mensaje", 14, True, INK, "middle")
    cols = [("Extensión", 80, BLUE_BG, BLUE), ("API GitHub", 250, GREY_BG, LINE), ("Runner", 420, AMBER_BG, AMBER),
            ("Orquestador", 590, TEAL_BG, TEAL), ("Foundry", 735, CORAL_BG, CORAL)]
    for name, x, bg, st in cols:
        f.box(x - 52, 42, 104, 34, name, (), bg, st, 10.5)
        f.d.add(Line(x, f._y(76), x, f._y(430), strokeColor=LINE, strokeWidth=1, strokeDashArray=[4, 4]))
    X = {n: x for n, x, _, _ in cols}
    steps = [
        (106, "Extensión", "API GitHub", "1  POST .../dispatches {modo, tarea, id}", BLUE, False),
        (134, "API GitHub", "Extensión", "2  204, sin número de ejecución", LINE, True),
        (166, "Runner", "API GitHub", "3  recoge el trabajo", AMBER, False),
        (198, "Runner", "Orquestador", "4  código + tarea", AMBER, False),
        (230, "Orquestador", "Foundry", "5  varias llamadas", TEAL, False),
        (258, "Foundry", "Orquestador", "6  respuestas", CORAL, True),
        (290, "Orquestador", "Runner", "7  patch.diff + resumen", TEAL, True),
        (322, "Runner", "API GitHub", "8  push de la rama + crear PR", AMBER, False),
        (360, "Extensión", "API GitHub", "9  GET runs (cada 15 s)", BLUE, False),
        (392, "API GitHub", "Extensión", "10  completed + enlace al PR", LINE, True),
    ]
    for y, a, b, t, c, dashed in steps:
        x1, x2 = X[a], X[b]
        f.arrow(x1, y, x2, y, c, 1.5, dashed=dashed)
        f.label((x1 + x2) / 2, y - 6, t, 9.5, INK)
    f.text(14, 444, "Todo es asíncrono: entre el paso 1 y el 10 pasan minutos. No sirve para autocompletar ni para chat en tiempo real.", 9.5, False, SLATE)
    return f.save("f2-secuencia")


def fig_secretos() -> Path:
    f = Fig(800, 330)
    f.text(400, 24, "Figura 3. Dónde vive cada credencial", 14, True, INK, "middle")
    f.zone(14, 44, 180, 260, "PC")
    f.zone(214, 44, 190, 260, "GITHUB")
    f.zone(424, 44, 190, 260, "SERVIDOR LOCAL")
    f.zone(634, 44, 152, 260, "FOUNDRY")
    f.box(26, 80, 156, 90, "Sesión de GitHub", ["del desarrollador:", "sus propios permisos", "(lanzar workflows)"], BLUE_BG, BLUE, 10.5)
    f.box(26, 190, 156, 90, "Nada más", ["ni el secreto de Foundry", "ni el token del", "orquestador"], GREY_BG, LINE, 10.5)
    f.box(226, 80, 166, 90, "Secretos de Actions", ["clave de la GitHub App", "token del orquestador"], AMBER_BG, AMBER, 10.5)
    f.box(226, 190, 166, 90, "Token de la App", ["dura 1 hora: crea", "ramas, PR y comentarios"], AMBER_BG, AMBER, 10.5)
    f.box(436, 80, 166, 90, "devfactory.env", ["client_id y client_secret", "de Foundry", "root:root 600"], TEAL_BG, TEAL, 10.5)
    f.box(436, 190, 166, 90, "Runner (ghrunner)", ["no puede leer", "devfactory.env"], TEAL_BG, TEAL, 10.5)
    f.box(646, 80, 128, 90, "Usuario de servicio", ["solo permiso para", "usar los modelos"], CORAL_BG, CORAL, 10.5)
    f.arrow(309, 170, 309, 190, AMBER)
    f.arrow(602, 125, 646, 125, CORAL)
    f.text(400, 322, "Si se pierde un portátil, no hay que cambiar ningún secreto del servidor ni de Foundry.", 10, False, SLATE, "middle")
    return f.save("f2-secretos")


if __name__ == "__main__":
    for fn in (fig_capas, fig_ejemplo, fig_arquitectura_ext, fig_secuencia_ext, fig_secretos):
        print(fn())

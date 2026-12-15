"""Genera los diagramas del manual como PNG en ./img (fuente unica para el .md y el PDF).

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


def fig_arquitectura() -> Path:
    f = Fig(780, 400)
    f.text(390, 24, "Figura 1. Componentes y comunicaciones", 14, True, INK, "middle")
    # clientes
    f.zone(14, 44, 190, 330, "RED LOCAL DE LA EMPRESA")
    f.box(28, 70, 162, 52, "PC de desarrollo", ["VS Code / Visual Studio"], BLUE_BG, BLUE)
    f.box(28, 134, 162, 52, "PowerShell o terminal", ["devfactory submit"], BLUE_BG, BLUE)
    f.box(28, 198, 162, 52, "Runner de GitHub Actions", ["opcional, otra máquina"], AMBER_BG, AMBER)
    f.text(109, 290, "Todos envían HTTPS", 10, False, SLATE, "middle")
    f.text(109, 304, "con la cabecera", 10, False, SLATE, "middle")
    f.text(109, 318, "Authorization: Bearer <token>", 9.5, False, INK, "middle", True)
    # servidor
    f.zone(250, 44, 516, 330, "SERVIDOR (Ubuntu Server)")
    f.box(268, 80, 130, 64, "Caddy", ["escucha en :443", "HTTPS"], TEAL_BG, TEAL)
    f.box(432, 80, 150, 64, "API DevFactory", ["127.0.0.1:8080", "cola de 1 trabajo"], TEAL_BG, TEAL)
    f.box(616, 80, 134, 64, "Ollama", ["127.0.0.1:11434", "sin autenticación"], CORAL_BG, CORAL)
    f.box(616, 190, 134, 52, "GPU NVIDIA", ["modelo en memoria"], CORAL_BG, CORAL)
    f.box(432, 190, 150, 64, "Agentes (8)", ["analista, programador,", "testers, docs, traductor"], BLUE_BG, BLUE)
    f.box(268, 190, 130, 64, "Sandbox Docker", ["sin red, solo lectura", "ejecuta pytest"], AMBER_BG, AMBER)
    f.box(432, 290, 150, 56, "Disco", ["/var/lib/devfactory", "trabajos y resultados"], GREY_BG, LINE)
    # flechas
    f.arrow(190, 96, 268, 108, BLUE)
    f.arrow(190, 160, 268, 116, BLUE)
    f.arrow(190, 224, 268, 124, AMBER)
    f.arrow(398, 112, 432, 112, TEAL)
    f.arrow(582, 112, 616, 112, CORAL)
    f.arrow(683, 144, 683, 190, CORAL)
    f.arrow(507, 144, 507, 190, BLUE)
    f.arrow(582, 222, 616, 222, CORAL, dashed=True)
    f.arrow(432, 222, 398, 222, AMBER)
    f.arrow(507, 254, 507, 290, LINE)
    f.label(415, 104, ":8080", 9, SLATE)
    f.label(599, 104, "HTTP local", 9, SLATE)
    return f.save("fig1-arquitectura")


def fig_secuencia() -> Path:
    f = Fig(800, 470)
    f.text(400, 24, "Figura 2. Vida de un trabajo, mensaje a mensaje", 14, True, INK, "middle")
    cols = [("Cliente", 90, BLUE_BG, BLUE), ("Caddy", 270, TEAL_BG, TEAL), ("API DevFactory", 450, TEAL_BG, TEAL),
            ("Agentes + Ollama", 620, CORAL_BG, CORAL), ("Sandbox", 738, AMBER_BG, AMBER)]
    for name, x, bg, st in cols:
        f.box(x - 52, 42, 104, 34, name, (), bg, st, 10.5)
        f.d.add(Line(x, f._y(76), x, f._y(450), strokeColor=LINE, strokeWidth=1, strokeDashArray=[4, 4]))
    X = {n: x for n, x, _, _ in cols}
    steps = [
        (110, "Cliente", "Caddy", "1  POST /v1/jobs  {prompt, languages}", BLUE),
        (140, "Caddy", "API DevFactory", "2  reenvía a 127.0.0.1:8080", TEAL),
        (170, "API DevFactory", "Cliente", "3  202 {\"id\": \"...\"}   (el trabajo queda en cola)", TEAL),
        (205, "API DevFactory", "Agentes + Ollama", "4  analista, programador, testers, docs", CORAL),
        (235, "Agentes + Ollama", "API DevFactory", "5  respuestas validadas (rutas y formato)", CORAL),
        (265, "API DevFactory", "Sandbox", "6  pytest en contenedor", AMBER),
        (295, "Sandbox", "API DevFactory", "7  resultado de los tests", AMBER),
        (330, "Cliente", "API DevFactory", "8  GET /v1/jobs/{id}  (repetido)  -> running", BLUE),
        (360, "API DevFactory", "Cliente", "9  done", TEAL),
        (395, "Cliente", "API DevFactory", "10  GET /v1/jobs/{id}/artifacts.zip", BLUE),
        (425, "API DevFactory", "Cliente", "11  el .zip: task.txt, report.txt, project/", TEAL),
    ]
    for y, a, b, t, c in steps:
        x1, x2 = X[a], X[b]
        f.arrow(x1, y, x2, y, c, 1.5, dashed=(a == "API DevFactory" and b == "Cliente"))
        f.label((x1 + x2) / 2, y - 6, t, 9.5, INK)
    f.text(14, 462, "Pasos 4 a 7: se repiten hasta DEVFACTORY_MAX_FIX_ROUNDS (por defecto 2) si los tests fallan.", 9.5, False, SLATE)
    return f.save("fig2-secuencia")


def fig_red() -> Path:
    f = Fig(780, 400)
    f.text(390, 24, "Figura 3. Zonas de red, puertos y cortafuegos", 14, True, INK, "middle")
    f.zone(14, 44, 220, 330, "RED DE DESARROLLO")
    f.box(28, 76, 192, 56, "PCs de desarrollo", ["y runner de Actions", "10.x.x.x (ejemplo)"], BLUE_BG, BLUE)
    f.box(28, 180, 192, 56, "PC de administración", ["10.0.0.5 (ejemplo)"], BLUE_BG, BLUE)
    f.zone(296, 44, 220, 330, "SERVIDOR")
    f.box(310, 76, 192, 56, "Puerto 443", ["Caddy: HTTPS hacia la API"], TEAL_BG, TEAL)
    f.box(310, 180, 192, 56, "Puerto 22 (SSH)", ["solo desde el PC de admin"], TEAL_BG, TEAL)
    f.box(310, 270, 192, 56, "8080 y 11434", ["API y Ollama: solo", "127.0.0.1, no se ven desde fuera"], CORAL_BG, CORAL)
    f.zone(576, 44, 190, 330, "INTERNET (solo salida)")
    f.box(590, 76, 162, 44, "github.com", ["código y runner"], GREY_BG, LINE)
    f.box(590, 132, 162, 44, "ollama.com", ["el modelo"], GREY_BG, LINE)
    f.box(590, 188, 162, 44, "pypi.org", ["dependencias"], GREY_BG, LINE)
    f.box(590, 244, 162, 44, "apt de Ubuntu", ["paquetes"], GREY_BG, LINE)
    f.arrow(220, 104, 310, 104, BLUE)
    f.arrow(220, 208, 310, 208, BLUE)
    f.label(238, 98, "443", 9.5)
    f.label(238, 202, "22", 9.5)
    f.arrow(502, 104, 590, 98, LINE)
    f.arrow(502, 110, 590, 154, LINE)
    f.arrow(502, 116, 590, 210, LINE)
    f.arrow(502, 122, 590, 266, LINE)
    f.label(546, 90, "443 saliente", 9)
    f.d.add(Rect(255, f._y(366), 4, 300, fillColor=CORAL, strokeColor=None))
    f.text(257, 386, "Cortafuegos (ufw)", 9.5, True, CORAL, "middle")
    f.text(671, 320, "Nada de internet puede", 10, False, SLATE, "middle")
    f.text(671, 334, "iniciar una conexión", 10, False, SLATE, "middle")
    f.text(671, 348, "hacia el servidor.", 10, False, SLATE, "middle")
    return f.save("fig3-red")


def fig_actions() -> Path:
    f = Fig(780, 330)
    f.text(390, 24, "Figura 4. GitHub Actions con un runner propio", 14, True, INK, "middle")
    f.zone(14, 44, 230, 250, "GITHUB (en internet)")
    f.box(30, 76, 198, 56, "Repositorio privado", ["workflow_dispatch"], GREY_BG, LINE)
    f.box(30, 156, 198, 64, "Cola de trabajos", ["etiqueta: devfactory"], GREY_BG, LINE)
    f.arrow(129, 132, 129, 156, LINE)
    f.zone(290, 44, 476, 250, "RED LOCAL DE LA EMPRESA")
    f.box(306, 150, 170, 76, "Runner autoalojado", ["consulta a GitHub", "si hay trabajo"], AMBER_BG, AMBER)
    f.box(570, 150, 180, 76, "Servidor DevFactory", ["https://devfactory.lan", "POST /v1/jobs"], TEAL_BG, TEAL)
    f.box(306, 240, 170, 44, "Resultado", ["artifacts.zip"], GREY_BG, LINE, 10.5)
    f.arrow(306, 178, 228, 178, AMBER, 1.6)
    f.arrow(228, 202, 306, 202, AMBER, 1.6, dashed=True)
    f.arrow(476, 178, 570, 178, TEAL)
    f.arrow(570, 202, 476, 202, TEAL, dashed=True)
    f.arrow(391, 226, 391, 240, AMBER)
    f.label(267, 170, "443 saliente", 9.5, AMBER)
    f.label(523, 168, "HTTPS + token", 9.5)
    f.text(14, 316, "GitHub nunca abre una conexión hacia la red de la empresa: es el runner quien sale a buscar el trabajo.", 10, False, SLATE)
    return f.save("fig4-actions")


def fig_flujo() -> Path:
    f = Fig(780, 330)
    f.text(390, 24, "Figura 5. Flujo de los agentes dentro de un trabajo", 14, True, INK, "middle")
    f.box(14, 130, 90, 54, "Prompt", ["+ idiomas"], GREY_BG, LINE)
    f.box(128, 130, 96, 54, "Analista", ["task.txt"], BLUE_BG, BLUE)
    f.box(248, 130, 96, 54, "Programador", ["app/"], BLUE_BG, BLUE)
    f.box(380, 54, 120, 44, "Tests unitarios", (), BLUE_BG, BLUE)
    f.box(380, 136, 120, 44, "Tests integración", (), BLUE_BG, BLUE)
    f.box(380, 218, 120, 44, "Tests e2e", (), BLUE_BG, BLUE)
    f.box(530, 130, 110, 54, "Verificador", ["Python, sin LLM"], AMBER_BG, AMBER)
    f.box(668, 54, 98, 44, "Doc. usuario", (), TEAL_BG, TEAL)
    f.box(668, 136, 98, 44, "Doc. técnica", (), TEAL_BG, TEAL)
    f.box(668, 218, 98, 44, "Traductor", ["-> .zip"], TEAL_BG, TEAL)
    f.arrow(104, 157, 128, 157)
    f.arrow(224, 157, 248, 157)
    for y in (76, 158, 240):
        f.arrow(344, 157, 380, y)
        f.arrow(500, y, 530, 157)
    f.arrow(640, 157, 668, 76, TEAL)
    f.arrow(640, 157, 668, 158, TEAL)
    f.arrow(717, 180, 717, 218, TEAL)
    f.d.add(Line(585, f._y(184), 585, f._y(300), strokeColor=CORAL, strokeWidth=1.6, strokeDashArray=[5, 3]))
    f.d.add(Line(585, f._y(300), 296, f._y(300), strokeColor=CORAL, strokeWidth=1.6, strokeDashArray=[5, 3]))
    f.arrow(296, 300, 296, 184, CORAL, dashed=True)
    f.label(440, 296, "si fallan: nueva ronda (máximo 2)", 9.5, CORAL)
    return f.save("fig5-flujo")


def fig_decision() -> Path:
    f = Fig(780, 340)
    f.text(390, 24, "Figura 6. Qué modelo gratuito elegir según la GPU", 14, True, INK, "middle")
    f.box(300, 44, 180, 50, "Ejecutar en el servidor", ["nvidia-smi"], GREY_BG, LINE)
    f.box(14, 160, 230, 60, "Sin GPU NVIDIA o menos de 24 GB", ["Un modelo gratuito no basta"], CORAL_BG, CORAL)
    f.box(275, 160, 230, 60, "24 a 32 GB de memoria de GPU", ["qwen3.8:27b (18 GB)", "OLLAMA_CONTEXT_LENGTH=32768"], TEAL_BG, TEAL)
    f.box(536, 160, 230, 60, "80 a 96 GB de memoria de GPU", ["qwen3-coder-next:q4_K_M (52 GB)", "OLLAMA_CONTEXT_LENGTH=65536"], TEAL_BG, TEAL)
    f.arrow(360, 94, 130, 160)
    f.arrow(390, 94, 390, 160)
    f.arrow(420, 94, 651, 160)
    f.box(14, 260, 230, 56, "Usar un modelo de pago", ["versión B: solo una clave de API"], AMBER_BG, AMBER)
    f.arrow(129, 220, 129, 260, CORAL)
    f.text(390, 250, "Ningún modelo de esta figura se ha probado con este proyecto.", 10, False, SLATE, "middle")
    f.text(390, 266, "Con qwen3:8b (12 GB) los tests generados no pasaron.", 10, False, SLATE, "middle")
    return f.save("fig6-decision-gpu")


if __name__ == "__main__":
    for fn in (fig_arquitectura, fig_secuencia, fig_red, fig_actions, fig_flujo, fig_decision):
        print(fn())

"""Genera las figuras del informe de modelos abiertos en ./img, en español (-es) y en inglés (-en).

Uso:  python graficos.py
Necesita: pip install reportlab pymupdf   (fuente Calibri de Windows)
Las cifras de coste salen de costes.py; las de memoria y hardware están en las tablas de abajo.
"""

from __future__ import annotations

import math
import tempfile
from pathlib import Path

import fitz
from reportlab.graphics import renderPDF
from reportlab.graphics.shapes import Circle, Drawing, Line, Polygon, Rect, String
from reportlab.lib import colors
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

import costes as C

HERE = Path(__file__).parent
IMG = HERE / "img"
FONTS = Path("C:/Windows/Fonts")
pdfmetrics.registerFont(TTFont("Body", str(FONTS / "calibri.ttf")))
pdfmetrics.registerFont(TTFont("Body-Bold", str(FONTS / "calibrib.ttf")))

INK = colors.HexColor("#14171F")
SLATE = colors.HexColor("#4B5563")
GRID = colors.HexColor("#E5E7EB")
BLUE, BLUE_BG = colors.HexColor("#2B4C7E"), colors.HexColor("#E3EAF4")
TEAL, TEAL_BG = colors.HexColor("#1F7A6D"), colors.HexColor("#DDF0E8")
CORAL, CORAL_BG = colors.HexColor("#E4572E"), colors.HexColor("#FBE4DC")
AMBER, AMBER_BG = colors.HexColor("#B7791F"), colors.HexColor("#FBEBCB")
PURPLE = colors.HexColor("#6B4E9B")
GREY_BG = colors.HexColor("#F3F4F6")
WHITE = colors.white

W = 760  # ancho lógico de todas las figuras
FS = 1.2  # factor de letra: las figuras se reducen al ancho de la página


def txt(d: Drawing, x, y, s, size=10, bold=False, color=INK, anchor="start"):
    d.add(String(x, y, s, fontName="Body-Bold" if bold else "Body", fontSize=size * FS, fillColor=color, textAnchor=anchor))


def num(v: float, lang: str) -> str:
    t = f"{v:,.0f}"
    return t.replace(",", ".") if lang == "es" else t


def save(d: Drawing, name: str) -> None:
    IMG.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        pdf = Path(tmp) / "f.pdf"
        renderPDF.drawToFile(d, str(pdf))
        doc = fitz.open(str(pdf))
        doc[0].get_pixmap(dpi=220).save(str(IMG / name))
        doc.close()
    print(IMG / name)


# ------------------------------------------------------------------ figura 1: memoria por modelo
# (nombre, GB de pesos cuantizados, GB totales con contexto de trabajo, licencia permisiva)
MODELOS = [
    ("gpt-oss-20b", 14, 17, True),
    ("Qwen3.8-27B", 18, 23, True),
    ("Gemma 4 31B", 19, 25, True),
    ("Devstral Small 2 (24B)", 15, 26, True),
    ("Qwen3-Coder-30B-A3B", 19, 26, True),
    ("Qwen3-Coder-Next (80B-A3B)", 52, 65, True),
    ("Nemotron 3 Super (120B-A12B)", 62, 70, False),
    ("gpt-oss-120b", 65, 72, True),
    ("Devstral 2 (123B)", 70, 90, False),
    ("DeepSeek V4-Flash (284B)", 167, 185, True),
    ("MiMo-V2.6-Flash (309B)", 178, 195, True),
    ("GLM-5.3-Flash (320B)", 176, 195, True),
    ("MiniMax-M3.1-Flash (428B)", 235, 255, False),
    ("GLM-5.3 (744B)", 410, 450, False),
    ("DeepSeek V4.1-Flash (552B)", 510, 545, True),
    ("Kimi K3.1 Pro (2,8T)", 1560, 1650, False),
]
NIVELES = [(32, "RTX 5090"), (96, "RTX PRO 6000"), (128, "128 GB unif."), (192, "2x PRO 6000"), (384, "4x PRO 6000"),
           (1128, "8x H200")]


def fig_memoria(lang: str) -> None:
    t = {"es": ("Memoria necesaria por modelo (GB, escala logarítmica)",
                "Barra oscura: pesos a 4 bits (o formato nativo). Barra clara: con contexto de trabajo (32K a 64K) y margen.",
                "Licencia con restricciones (revisar)"),
         "en": ("Memory needed per model (GB, log scale)",
                "Dark bar: 4-bit (or native) weights. Light bar: with working context (32K to 64K) and headroom.",
                "Licence with restrictions (check)")}[lang]
    rh = 22
    top = 70
    h = top + len(MODELOS) * rh + 40
    d = Drawing(W, h)
    txt(d, 0, h - 16, t[0], 13, True)
    txt(d, 0, h - 34, t[1], 9.5, False, SLATE)
    left, right = 215, W - 50
    lo, hi = math.log(8), math.log(2048)

    def x(v):
        return left + (math.log(v) - lo) / (hi - lo) * (right - left)

    y0 = 30
    yt = h - top + 8
    for v in (8, 16, 32, 64, 128, 256, 512, 1024, 2048):
        d.add(Line(x(v), y0, x(v), yt, strokeColor=GRID, strokeWidth=0.6))
        txt(d, x(v), y0 - 13, f"{v}", 8.5, False, SLATE, "middle")
    for v, name in NIVELES:
        d.add(Line(x(v), y0, x(v), yt, strokeColor=CORAL, strokeWidth=1, strokeDashArray=[3, 2]))
        txt(d, x(v) + 2, yt + 4 + (8 if name in ("128 GB unif.", "4x PRO 6000") else 0), name, 7.5, True, CORAL)
    for i, (name, wq, wt, ok) in enumerate(MODELOS):
        y = h - top - 12 - i * rh
        txt(d, left - 8, y + 3, name, 9.5, False, INK if ok else AMBER, "end")
        d.add(Rect(left, y, x(wt) - left, 12, fillColor=BLUE_BG if ok else AMBER_BG, strokeColor=None))
        d.add(Rect(left, y, x(wq) - left, 12, fillColor=BLUE if ok else AMBER, strokeColor=None))
        txt(d, x(wt) + 4, y + 3, f"~{wt} GB", 8.5, True, SLATE)
    d.add(Rect(left, 4, 10, 8, fillColor=AMBER, strokeColor=None))
    txt(d, left + 14, 5, t[2], 8.5, False, SLATE)
    save(d, f"fig1-memoria-{lang}.png")


# ------------------------------------------------------------------ figura 2: hardware (memoria frente a ancho de banda)
HW = [  # nombre, GB, GB/s, precio orientativo, color
    ("RTX 3090 (2ª mano)", "RTX 3090 (used)", 24, 936, "?", SLATE),
    ("RTX 5090", "RTX 5090", 32, 1790, "6-9 k€", BLUE),
    ("RTX PRO 6000", "RTX PRO 6000", 96, 1790, "16-17 k€", BLUE),
    ("Mac Studio M3 Ultra", "Mac Studio M3 Ultra", 96, 819, "~5 k$", PURPLE),
    ("Ryzen AI Max+ 395", "Ryzen AI Max+ 395", 128, 256, "2,7-4 k$", TEAL),
    ("DGX Spark", "DGX Spark", 128, 273, "4-4,7 k$", TEAL),
    ("2x RTX PRO 6000", "2x RTX PRO 6000", 192, 1790, "33 k€", BLUE),
    ("4x RTX PRO 6000", "4x RTX PRO 6000", 384, 1790, "66 k€", BLUE),
    ("H200 (x1 de 8)", "H200 (1 of 8)", 141, 4800, "4 GPU: 100 k$+", CORAL),
]


def fig_hardware(lang: str) -> None:
    t = {"es": ("Hardware: cuánta memoria (cabe el modelo) y qué ancho de banda (velocidad al generar)",
                "Memoria para modelo, GB (log)", "Ancho de banda por GPU o equipo, GB/s (log)",
                "Más a la derecha: modelos más grandes. Más arriba: más tokens por segundo con el mismo modelo."),
         "en": ("Hardware: how much memory (does the model fit) and what bandwidth (generation speed)",
                "Memory for the model, GB (log)", "Bandwidth per GPU or box, GB/s (log)",
                "Further right: bigger models. Higher up: more tokens per second with the same model.")}[lang]
    h = 400
    d = Drawing(W, h)
    txt(d, 0, h - 16, t[0], 13, True)
    txt(d, 0, h - 34, t[3], 9.5, False, SLATE)
    left, right, bot, topy = 70, W - 30, 50, h - 60
    gx = lambda v: left + (math.log(v) - math.log(16)) / (math.log(512) - math.log(16)) * (right - left)
    gy = lambda v: bot + (math.log(v) - math.log(150)) / (math.log(8000) - math.log(150)) * (topy - bot)
    for v in (16, 32, 64, 128, 256, 512):
        d.add(Line(gx(v), bot, gx(v), topy, strokeColor=GRID, strokeWidth=0.6))
        txt(d, gx(v), bot - 14, str(v), 9, False, SLATE, "middle")
    for v in (200, 500, 1000, 2000, 5000):
        d.add(Line(left, gy(v), right, gy(v), strokeColor=GRID, strokeWidth=0.6))
        txt(d, left - 6, gy(v) - 3, num(v, lang), 9, False, SLATE, "end")
    txt(d, (left + right) / 2, bot - 30, t[1], 9.5, True, SLATE, "middle")
    txt(d, left, topy + 8, t[2], 9.5, True, SLATE)
    offs = {"RTX PRO 6000": (8, -14), "2x RTX PRO 6000": (8, -14), "4x RTX PRO 6000": (-8, 8), "DGX Spark": (8, 6),
            "Ryzen AI Max+ 395": (8, -14), "RTX 5090": (8, 6), "Mac Studio M3 Ultra": (-8, 8), "H200 (x1 de 8)": (8, 6),
            "RTX 3090 (2ª mano)": (8, -12)}
    for es, en, gb, bw, price, col in HW:
        cx, cy = gx(gb), gy(bw)
        d.add(Circle(cx, cy, 6, fillColor=col, strokeColor=WHITE, strokeWidth=1))
        dx, dy = offs.get(es, (8, 6))
        anchor = "end" if dx < 0 else "start"
        txt(d, cx + dx, cy + dy, es if lang == "es" else en, 9.5, True, INK, anchor)
        txt(d, cx + dx, cy + dy - 11, price if lang == "es" else price.replace(",", "."), 8.5, False, SLATE, anchor)
    save(d, f"fig2-hardware-{lang}.png")


# ------------------------------------------------------------------ figura 3: coste mensual frente a tareas
def fig_equilibrio(lang: str) -> None:
    t = {"es": ("Coste mensual según el número de tareas DevFactory al mes (USD)",
                "Líneas rectas: Foundry (paga por token). Líneas planas: servidor propio (coste fijo: amortización, luz, administración).",
                "Tareas al mes", "propio"),
         "en": ("Monthly cost by number of DevFactory tasks per month (USD)",
                "Sloped lines: Foundry (pay per token). Flat lines: own server (fixed cost: depreciation, power, admin).",
                "Tasks per month", "own")}[lang]
    h = 380
    d = Drawing(W, h)
    txt(d, 0, h - 16, t[0], 13, True)
    txt(d, 0, h - 34, t[1], 9.5, False, SLATE)
    left, right, bot, topy = 60, W - 215, 45, h - 55
    xmax, ymax = 3000, 3200
    gx = lambda v: left + v / xmax * (right - left)
    gy = lambda v: bot + min(v, ymax) / ymax * (topy - bot)
    for v in range(0, xmax + 1, 500):
        d.add(Line(gx(v), bot, gx(v), topy, strokeColor=GRID, strokeWidth=0.6))
        txt(d, gx(v), bot - 14, num(v, lang), 9, False, SLATE, "middle")
    for v in range(0, ymax + 1, 400):
        d.add(Line(left, gy(v), right, gy(v), strokeColor=GRID, strokeWidth=0.6))
        txt(d, left - 6, gy(v) - 3, num(v, lang), 9, False, SLATE, "end")
    txt(d, (left + right) / 2, bot - 30, t[2], 9.5, True, SLATE, "middle")
    labels = []
    for m, col, nm in [("Claude 5.5 Opus", CORAL, "Foundry Opus 5.5"), ("Claude 5.5 Sonnet", AMBER, "Foundry Sonnet 5.5"),
                       ("GPT-OSS-120B", TEAL, "Foundry gpt-oss-120b"), ("Claude 5.5 Haiku (<=100k)", PURPLE, "Foundry Haiku 5.5")]:
        c = C.foundry_usd_tarea(m)
        xe = min(xmax, ymax / c)
        d.add(Line(gx(0), gy(0), gx(xe), gy(c * xe), strokeColor=col, strokeWidth=2.2))
        cs = f"{c:.2f}".replace(".", "," if lang == "es" else ".")
        labels.append((gy(c * xmax) if c * xmax <= ymax else topy, f"{nm}: {cs} $/{'tarea' if lang == 'es' else 'task'}", col))
    for s, col in [(C.SERVIDORES[0], SLATE), (C.SERVIDORES[1], BLUE), (C.SERVIDORES[2], INK), (C.SERVIDORES[4], BLUE)]:
        v = s.total_usd_mes()
        d.add(Line(gx(0), gy(v), gx(xmax), gy(v), strokeColor=col, strokeWidth=2, strokeDashArray=[6, 3]))
        name = (s.nombre_es if lang == "es" else s.nombre_en).split(" (")[0]
        labels.append((gy(v), f"{name}: {num(v, lang)} $/{'mes' if lang == 'es' else 'mo'}", col))
    labels.sort(key=lambda r: r[0])
    last = -99
    for y, s, col in labels:
        y = max(y, last + 13)
        y = max(y, last + 15)
        last = y
        txt(d, right + 6, y - 3, s, 8.5, True, col)
    save(d, f"fig3-equilibrio-{lang}.png")


# ------------------------------------------------------------------ figura 4: coste por tarea a 1.000 tareas/mes
def fig_coste_tarea(lang: str) -> None:
    n = 1000
    t = {"es": (f"Coste por tarea con {n:,} tareas al mes (USD; tarea = 85.000 tokens de entrada y 48.000 de salida)".replace(",", "."),
                "Foundry: tarifa NA a 0,00055 USD por compute-second (valor implícito, no publicado). Propio: coste fijo / 1.000 tareas."),
         "en": (f"Cost per task at {n:,} tasks per month (USD; task = 85,000 input and 48,000 output tokens)",
                "Foundry: NA rate at 0.00055 USD per compute-second (implied, not published). Own: fixed cost / 1,000 tasks.")}[lang]
    rows = [(f"Foundry {m}", C.foundry_usd_tarea(m), CORAL) for m in
            ("Claude 5.5 Opus", "Kimi K3.1 Pro", "Claude 5.5 Sonnet", "GPT-6.1 Sol", "GLM 5.3", "DeepSeek V4.1 Flash",
             "Qwen3 235B A22B", "GPT-OSS-120B", "Claude 5.5 Haiku (<=100k)")]
    own = "Propio" if lang == "es" else "Own"
    for s in C.SERVIDORES:
        name = f"{own}: {(s.nombre_es if lang == 'es' else s.nombre_en)}"
        if s.capacidad_tareas_mes() < n:
            cap = f"{round(s.capacidad_tareas_mes(), -2):.0f}"
            name = s.nombre_es.split(" (")[0] if lang == "es" else s.nombre_en.split(",")[0]
            name = f"{own}: {name} ({'no llega, máx.' if lang == 'es' else 'cannot, max'} ~{cap})"
        rows.append((name, C.coste_tarea_propio_usd(s, n), SLATE if s.capacidad_tareas_mes() < n else BLUE))
    rows.sort(key=lambda r: -r[1])
    rh = 20
    h = 60 + len(rows) * rh + 10
    d = Drawing(W, h)
    txt(d, 0, h - 16, t[0], 12.5, True)
    txt(d, 0, h - 34, t[1], 9.5, False, SLATE)
    left, right = 310, W - 60
    vmax = max(r[1] for r in rows)
    for i, (name, v, col) in enumerate(rows):
        y = h - 62 - i * rh
        txt(d, left - 8, y + 3, name.replace(" (<=100k)", ""), 9.5, False, INK, "end")
        d.add(Rect(left, y, max(v / vmax * (right - left), 1.5), 12, fillColor=col, strokeColor=None))
        txt(d, left + v / vmax * (right - left) + 5, y + 3, f"{v:.2f}".replace(".", "," if lang == "es" else "."), 9, True, SLATE)
    save(d, f"fig4-coste-tarea-{lang}.png")


# ------------------------------------------------------------------ figura 5: árbol de decisión
def box(d, x, y, w, h, text, fill, stroke, size=9.5, bold=False):
    d.add(Rect(x, y, w, h, rx=6, ry=6, fillColor=fill, strokeColor=stroke, strokeWidth=1.2))
    lines = simpleSplit(text, "Body-Bold" if bold else "Body", size * FS, w - 14)
    lh = size * FS + 2.5
    y0 = y + h / 2 + (len(lines) - 1) * lh / 2 - size / 3
    for i, ln in enumerate(lines):
        txt(d, x + w / 2, y0 - i * lh, ln, size, bold, INK, "middle")


def arrow(d, x1, y1, x2, y2, label=None):
    d.add(Line(x1, y1, x2, y2, strokeColor=SLATE, strokeWidth=1.1))
    a = math.atan2(y2 - y1, x2 - x1)
    d.add(Polygon([x2, y2, x2 - 7 * math.cos(a - 0.4), y2 - 7 * math.sin(a - 0.4), x2 - 7 * math.cos(a + 0.4),
                   y2 - 7 * math.sin(a + 0.4)], fillColor=SLATE, strokeColor=SLATE))
    if label:
        txt(d, (x1 + x2) / 2 + 5, (y1 + y2) / 2 + 2, label, 8.5, True, SLATE)


def fig_decision(lang: str) -> None:
    es = lang == "es"
    h = 400
    d = Drawing(W, h)
    txt(d, 0, h - 16, "Cómo elegir: dos preguntas" if es else "How to choose: two questions", 13, True)
    box(d, 230, 320, 300, 42, "¿Puede el código salir de la empresa hacia Foundry?" if es else "May the code leave the company for Foundry?",
        GREY_BG, SLATE, 10.5, True)
    box(d, 0, 200, 250, 70, ("Seguir con Foundry. Un modelo abierto alojado por Foundry (gpt-oss-120b, Qwen3 235B) cuesta unos 0,04-0,05 $ por tarea"
                             if es else "Stay on Foundry. An open model hosted by Foundry (gpt-oss-120b, Qwen3 235B) costs about 0.04-0.05 $ per task"),
        TEAL_BG, TEAL, 9.5)
    arrow(d, 300, 320, 160, 270, "Sí" if es else "Yes")
    box(d, 420, 220, 330, 42, ("No: ¿cuántas personas lo usarán a la vez?" if es else "No: how many people will use it at once?"),
        GREY_BG, SLATE, 10.5, True)
    arrow(d, 470, 320, 560, 262, "No")
    w3 = 240
    xs = [10, 260, 510]
    texts = [("TOP 2 · 1 a 3 personas o piloto. RTX 5090 32 GB (o mini PC de 128 GB) + Ollama + Qwen3.8-27B o Devstral Small 2. ~12 k€"
              if es else "TOP 2 · 1 to 3 people or pilot. RTX 5090 32 GB (or 128 GB mini PC) + Ollama + Qwen3.8-27B or Devstral Small 2. ~12 k€"),
             ("TOP 1 · equipo de 5 a 15. 1x RTX PRO 6000 96 GB + vLLM + Qwen3-Coder-Next; gpt-oss-120b como segundo modelo. ~22 k€"
              if es else "TOP 1 · team of 5 to 15. 1x RTX PRO 6000 96 GB + vLLM + Qwen3-Coder-Next; gpt-oss-120b as second model. ~22 k€"),
             ("TOP 3 · más de 15-20 o máxima calidad. 4x RTX PRO 6000 Max-Q + vLLM + GLM-5.3-Flash o DeepSeek V4-Flash (MIT). ~80 k€"
              if es else "TOP 3 · over 15-20, or top quality. 4x RTX PRO 6000 Max-Q + vLLM + GLM-5.3-Flash or DeepSeek V4-Flash (MIT). ~80 k€")]
    fills = [(BLUE_BG, BLUE), (CORAL_BG, CORAL), (AMBER_BG, AMBER)]
    labels = (["1-3", "5-15", "15+"])
    for x, t_, (f, st), lb in zip(xs, texts, fills, labels):
        box(d, x, 40, w3, 100, t_, f, st, 9.8, x == 260)
        arrow(d, 585, 220, x + w3 / 2, 140, lb)
    txt(d, 0, 14, ("Si no hay presupuesto para la GPU: empezar por TOP 2 o por el modelo abierto alojado en Foundry, y medir antes de comprar."
                   if es else "If there is no GPU budget: start with TOP 2 or with the open model hosted on Foundry, and measure before buying."),
        9.5, False, SLATE)
    save(d, f"fig5-decision-{lang}.png")


if __name__ == "__main__":
    for lg in ("es", "en"):
        fig_memoria(lg)
        fig_hardware(lg)
        fig_equilibrio(lg)
        fig_coste_tarea(lg)
        fig_decision(lg)

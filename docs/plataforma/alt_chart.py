"""Genera img-alt/fig-cost-by-type.png: coste mensual aproximado por tipo de solucion (escala logaritmica).

Uso:  python alt_chart.py     (usa Fig de servidor-local/manual/diagramas.py)
Valores de ALTERNATIVAS.md y 02-costes.md (EUR convertidos a USD con 1,1).
"""

import math
import sys
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "servidor-local" / "manual"))
from diagramas import (AMBER, AMBER_BG, BLUE, BLUE_BG, CORAL, CORAL_BG, INK, LINE, SLATE, TEAL, TEAL_BG, Fig)  # noqa: E402
from reportlab.graphics.shapes import Line, Rect  # noqa: E402

ROWS = [
    ("A  Custom build, Azure Foundry", 125, 150, TEAL),
    ("B  Custom build, direct model API", 127, 302, TEAL),
    ("C  Custom build, self-hosted models", 235, 1100, CORAL),
    ("D  DevFactory, paid model (200 tasks)", 80, 80, BLUE),
    ("E  Copilot Studio", 125, 246, AMBER),
    ("F  Microsoft 365 Copilot agent", 10, 610, AMBER),
    ("G  GitHub Copilot", 630, 1005, AMBER),
    ("H  GitLab Duo", 1323, 3554, AMBER),
]
LO, HI = 10, 5000
X0, X1 = 250, 740


def x(v: float) -> float:
    return X0 + (math.log10(v) - math.log10(LO)) / (math.log10(HI) - math.log10(LO)) * (X1 - X0)


f = Fig(780, 380)
f.text(390, 24, "Figure 1. Approximate monthly cost by solution type, 20 developers (USD, log scale)", 13, True, INK, "middle")
for tick in (10, 30, 100, 300, 1000, 3000):
    f.d.add(Line(x(tick), f._y(48), x(tick), f._y(318), strokeColor=LINE, strokeWidth=0.6, strokeDashArray=[3, 3]))
    f.text(x(tick), 336, f"${tick:,}", 9.5, False, SLATE, "middle")
for i, (name, lo, hi, color) in enumerate(ROWS):
    y = 62 + i * 32
    f.text(14, y + 13, name, 10.5, False, INK)
    if lo == hi:
        f.d.add(Rect(x(lo) - 4, f._y(y + 18), 8, 18, rx=3, ry=3, fillColor=color, strokeColor=None))
        f.text(x(lo) + 10, y + 13, f"~${lo}", 9.5, True, INK)
    else:
        f.d.add(Rect(x(lo), f._y(y + 18), x(hi) - x(lo), 18, rx=3, ry=3, fillColor=color, strokeColor=None))
        f.text(x(hi) + 6, y + 13, f"${lo:,} to {hi:,}", 9.5, True, INK)
f.text(14, 362, "C converted from EUR at 1.1. D is per 200 tasks, not per team. F's low end assumes no licences (unverified).", 9, False, SLATE)
print(f.save("fig-cost-by-type", out_dir=HERE / "img-alt"))

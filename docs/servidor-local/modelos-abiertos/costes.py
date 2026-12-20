"""Fuente única de las cifras de coste del informe de modelos abiertos (ES y EN).

Uso:  python costes.py        -> imprime las tablas que se copian en los .md
Lo importan graficos.py y nadie más. Todas las cifras son estimaciones con los supuestos de abajo.
"""

from __future__ import annotations

from dataclasses import dataclass

# ------------------------------------------------------------------ supuestos generales
EUR_USD = 1.15            # tipo de cambio supuesto; ajustar antes de presupuestar
KWH_EUR = 0.22            # precio de la electricidad supuesto para una empresa en España (dic. 2026)
AMORT_MESES = 36          # amortización del hardware
HORA_EUR = 50             # coste de una hora de administración de sistemas
HORAS_CARGA_MES = 10 * 22  # 10 h de uso por día laborable
HORAS_MES = 730

# Tarea tipo de DevFactory (docs/servidor-local/02-modelos-y-costes.md): 85.000 de entrada y 48.000 de salida
TAREA_IN, TAREA_OUT = 85_000, 48_000

# ------------------------------------------------------------------ Palantir Foundry
# Compute-seconds por 10.000 tokens, región North America, tabla oficial consultada el 2026-12-20
# (palantir.com/docs/foundry/aip/aip-compute-usage). Entre paréntesis, EU / UK.
FOUNDRY = {
    "Claude 5.5 Opus": (72.7, 363.6),          # EU 61.5 / 307.7
    "Claude 5.5 Sonnet": (36.4, 181.8),        # EU 30.8 / 153.8
    "Claude 5.5 Haiku (<=100k)": (1.8, 9.1),   # EU 1.5 / 7.7
    "GPT-6.1 Sol": (32.7, 163.6),              # EU 27.7 / 138.5
    "GPT-6 Luna": (1.6, 8.2),                  # EU 1.4 / 6.9
    "Kimi K3.1 Pro": (50.2, 250.9),
    "GLM 5.3": (25.5, 80.0),
    "DeepSeek V4.1 Flash": (8.2, 32.7),
    "Qwen3 235B A22B": (3.4, 13.3),
    "GPT-OSS-120B": (2.5, 9.8),
    "GPT-OSS-20B": (1.1, 4.9),
}
# Valor implícito de un compute-second: Claude 5.5 Sonnet cuesta 2 / 10 USD por millón en la lista de
# Anthropic y 3.640 / 18.180 compute-seconds por millón en Foundry -> 0,00055 USD por compute-second.
# Palantir NO publica este valor: depende del contrato. Es solo una referencia para comparar.
USD_POR_CS = 0.00055
RECARGO_REGIONAL = 1.10   # desde el 1-nov-2026, si la inferencia se restringe a una región (1,5x modelos abiertos vía Fireworks)


def foundry_usd_por_millon(modelo: str) -> tuple[float, float]:
    i, o = FOUNDRY[modelo]
    return i * 100 * USD_POR_CS, o * 100 * USD_POR_CS


def foundry_cs_tarea(modelo: str) -> float:
    i, o = FOUNDRY[modelo]
    return TAREA_IN * i / 10_000 + TAREA_OUT * o / 10_000


def foundry_usd_tarea(modelo: str, recargo: float = 1.0) -> float:
    return foundry_cs_tarea(modelo) * USD_POR_CS * recargo


# ------------------------------------------------------------------ servidores propios
@dataclass
class Servidor:
    clave: str
    nombre_es: str
    nombre_en: str
    gpu_eur: float          # GPU o equipo de memoria unificada
    resto_eur: float        # CPU, placa, RAM, discos, fuente, chasis
    w_carga: float          # consumo del equipo entero con el modelo trabajando
    w_reposo: float
    horas_admin: float      # mantenimiento al mes
    tok_s_agregado: float   # tokens de salida por segundo sumando peticiones en paralelo (estimación prudente)

    @property
    def capex(self) -> float:
        return self.gpu_eur + self.resto_eur

    def kwh_mes(self) -> float:
        return (self.w_carga * HORAS_CARGA_MES + self.w_reposo * (HORAS_MES - HORAS_CARGA_MES)) / 1000

    def eur_mes(self) -> dict[str, float]:
        return {"amortizacion": self.capex / AMORT_MESES, "electricidad": self.kwh_mes() * KWH_EUR,
                "administracion": self.horas_admin * HORA_EUR}

    def total_eur_mes(self) -> float:
        return sum(self.eur_mes().values())

    def total_usd_mes(self) -> float:
        return self.total_eur_mes() * EUR_USD

    def capacidad_tareas_mes(self) -> float:
        # 50 % de eficiencia: colas, prefill, reintentos, horas sin trabajo
        return self.tok_s_agregado * 3600 * HORAS_CARGA_MES * 0.5 / TAREA_OUT


SERVIDORES = [
    Servidor("D", "Mini PC 128 GB (memoria unificada)", "Mini PC, 128 GB unified memory", 3_200, 0, 170, 20, 2, 60),
    Servidor("B", "1x RTX 5090 32 GB", "1x RTX 5090 32 GB", 7_500, 4_500, 700, 120, 3, 400),
    Servidor("E", "1x RTX PRO 6000 96 GB", "1x RTX PRO 6000 96 GB", 16_500, 6_000, 850, 150, 4, 500),
    Servidor("F", "2x RTX PRO 6000 (192 GB)", "2x RTX PRO 6000 (192 GB)", 33_000, 8_000, 1_450, 220, 5, 1_000),
    Servidor("G", "4x RTX PRO 6000 Max-Q (384 GB)", "4x RTX PRO 6000 Max-Q (384 GB)", 66_000, 14_000, 1_800, 300, 6, 600),
]


def coste_tarea_propio_usd(s: Servidor, tareas_mes: float) -> float:
    return s.total_usd_mes() / tareas_mes


def punto_equilibrio(s: Servidor, modelo: str, recargo: float = 1.0) -> float:
    return s.total_usd_mes() / foundry_usd_tarea(modelo, recargo)


if __name__ == "__main__":
    print("== Foundry: USD por millón (implícito) y por tarea ==")
    for m in FOUNDRY:
        i, o = foundry_usd_por_millon(m)
        print(f"{m:28s} in {i:6.3f}  out {o:7.3f}  cs/tarea {foundry_cs_tarea(m):8.1f}  "
              f"USD/tarea {foundry_usd_tarea(m):.4f}  con recargo {foundry_usd_tarea(m, RECARGO_REGIONAL):.4f}  "
              f"1000 tareas {foundry_usd_tarea(m) * 1000:8.1f}")
    print("\n== Servidores propios ==")
    for s in SERVIDORES:
        d = s.eur_mes()
        print(f"{s.clave} {s.nombre_es:34s} capex {s.capex:8.0f} EUR | amort {d['amortizacion']:6.0f} elec {d['electricidad']:5.0f} "
              f"({s.kwh_mes():5.0f} kWh) admin {d['administracion']:4.0f} | total {s.total_eur_mes():6.0f} EUR = {s.total_usd_mes():6.0f} USD/mes"
              f" | capacidad {s.capacidad_tareas_mes():6.0f} tareas/mes")
        for n in (200, 500, 1000, 2000, 5000):
            print(f"     {n:5d} tareas -> {coste_tarea_propio_usd(s, n):6.3f} USD/tarea, "
                  f"{s.total_usd_mes() / (n * (TAREA_IN + TAREA_OUT) / 1e6):7.2f} USD por millón de tokens")
        for m in ("Claude 5.5 Opus", "Claude 5.5 Sonnet", "GPT-6.1 Sol", "Claude 5.5 Haiku (<=100k)", "GPT-OSS-120B"):
            print(f"     equilibrio frente a {m:26s}: {punto_equilibrio(s, m):9.0f} tareas/mes "
                  f"(con recargo {punto_equilibrio(s, m, RECARGO_REGIONAL):9.0f})")

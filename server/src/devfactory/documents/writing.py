"""How a value is written in a page."""

from __future__ import annotations

import datetime as dt
import re

from devfactory.documents.data import Cell, is_number

_COMMA_LANGUAGES = {"es", "ca", "eu", "gl", "pt", "fr", "de", "it", "nl", "pl"}
_IDENTIFIER = re.compile(r"\b(id|code|c[oó]digo|ref|number|n[ºo°]|n[uú]mero|year|a[ñn]o|zip|cp)\b", re.IGNORECASE)


def decimals_of(values: list[Cell]) -> int:
    """How many decimals a column needs, up to two, or four if everything in it is small."""
    numbers = [v for v in values if is_number(v)]
    most = 4 if any(numbers) and all(abs(v) < 1 for v in numbers) else 2
    if all(float(v).is_integer() for v in numbers):
        return 0
    return next((n for n in range(1, most) if all(round(v, n) == round(v, most) for v in numbers)), most) if most == 4 else 2


def is_plain(name: str, values: list[Cell]) -> bool:
    """Years and codes are numbers that nobody writes with thousands."""
    numbers = [v for v in values if is_number(v)]
    whole = all(isinstance(v, int) for v in numbers)
    return whole and (bool(_IDENTIFIER.search(name)) or all(1900 <= v <= 2100 for v in numbers))


def write_number(value: int | float, decimals: int, language: str, plain: bool = False) -> str:
    text = f"{value:.{decimals}f}" if plain else f"{value:,.{decimals}f}"
    return text.translate(str.maketrans(",.", ".,")) if language in _COMMA_LANGUAGES else text


def write_column(name: str, values: list[Cell], language: str) -> list[str]:
    decimals, plain = decimals_of(values), is_plain(name, values)
    european = language in _COMMA_LANGUAGES

    def one(value: Cell) -> str:
        if value is None:
            return ""
        if is_number(value):
            return write_number(value, decimals, language, plain)
        if isinstance(value, dt.date) and european:
            return value.strftime("%d/%m/%Y %H:%M" if isinstance(value, dt.datetime) else "%d/%m/%Y")
        return str(value)

    return [one(value) for value in values]


def shorten(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"

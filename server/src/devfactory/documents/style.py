"""The look the documents share, with the colors and the logo of the company if it gives them."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from devfactory.config import ConfigError, Settings

INK = "#191919"
MUTED = "#666666"
LINE = "#D9DDE3"
BAND = "#F5F7FA"
HEAD = "#1F3A5F"
WHITE = "#FFFFFF"
# For charts, in this order: neighbours can be told apart with any kind of colour blindness.
SERIES = ("#257DE0", "#F47230", "#00B894", "#F2A600", "#EE7FAC", "#008A17")
READABLE = 3.0  # the least contrast of large letters (WCAG)
MAX_LOGO_BYTES = 2_000_000
_COLOR = re.compile(r"#[0-9A-Fa-f]{6}")


@dataclass(frozen=True)
class Brand:
    head: str = HEAD  # behind the first line of the tables and in the cover
    series: tuple[str, ...] = SERIES
    logo: str = ""  # a PNG or JPEG file
    proportion: float = 1.0  # of the logo: its width by its height

    @property
    def on_head(self) -> str:
        """What is read on `head`."""
        return WHITE if contrast(self.head, WHITE) >= READABLE else INK

    @property
    def title(self) -> str:
        """The titles, on white: a light color would not be read."""
        return self.head if contrast(self.head, WHITE) >= READABLE else INK

    def logo_size(self, width: float, height: float) -> tuple[float, float]:
        """As large as it fits there."""
        return (width, width / self.proportion) if self.proportion > width / height else (height * self.proportion, height)


def _light(color: str) -> float:
    parts = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    red, green, blue = (p / 12.92 if p <= 0.04045 else ((p + 0.055) / 1.055) ** 2.4 for p in parts)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def contrast(one: str, other: str) -> float:
    dark, light = sorted((_light(one), _light(other)))
    return (light + 0.05) / (dark + 0.05)


def brand_of(settings: Settings) -> Brand:
    """The first color is the one of the headings, and the others the ones of the charts. Those missing are ours."""
    colors = [color.upper() for color in settings.documents_colors]
    if not all(_COLOR.fullmatch(color) for color in colors) or len(colors) > 1 + len(SERIES):
        raise ConfigError(f"DEVFACTORY_DOCUMENTS_COLORS must be up to {1 + len(SERIES)} colors such as #1F3A5F,#257DE0")
    head, series = (colors[0], tuple(colors[1:])) if colors else (HEAD, ())
    proportion = _proportion(settings.documents_logo) if settings.documents_logo else 1.0
    return Brand(head, (*series, *(c for c in SERIES if c not in series))[: len(SERIES)], settings.documents_logo, proportion)


def _proportion(path: str) -> float:
    from PIL import Image

    try:
        if Path(path).stat().st_size > MAX_LOGO_BYTES:
            raise ConfigError(f"DEVFACTORY_DOCUMENTS_LOGO: {path} is larger than {MAX_LOGO_BYTES // 1_000_000} MB.")
        with Image.open(path, formats=("PNG", "JPEG")) as image:
            image.verify()
            return image.width / image.height
    except (OSError, SyntaxError, ValueError) as exc:
        raise ConfigError(f"DEVFACTORY_DOCUMENTS_LOGO: {path} has to be a PNG or JPEG image.") from exc

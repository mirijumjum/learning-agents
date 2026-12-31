"""Reading settings from environment variables, and checking them."""

from __future__ import annotations

from collections.abc import Mapping, MutableMapping
from urllib.parse import urlsplit

LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")
LANGUAGES = {
    "es": "Spanish",
    "en": "English",
    "fr": "French",
    "de": "German",
    "it": "Italian",
    "pt": "Portuguese",
    "ca": "Catalan",
    "eu": "Basque",
    "gl": "Galician",
    "nl": "Dutch",
    "pl": "Polish",
    "ja": "Japanese",
    "zh": "Chinese (Simplified)",
}


# The server was called DevFactory until its version 0.15: its settings are still read.
OLD_PREFIX, PREFIX = "DEVFACTORY_", "PATOLINK_"


def old_names(values: Mapping[str, str]) -> dict[str, str]:
    """The settings written with the old prefix, with the new one. One that already has its new name wins."""
    renamed = {PREFIX + name.removeprefix(OLD_PREFIX): value for name, value in values.items() if name.startswith(OLD_PREFIX)}
    return {name: value for name, value in renamed.items() if name not in values}


def adopt_old_names(values: MutableMapping[str, str]) -> int:
    """Adds them to these variables, and says how many there were."""
    found = old_names(values)
    values.update(found)
    return len(found)


class ConfigError(RuntimeError):
    """The server is not set up correctly. The message says what to change and holds no secret."""


def is_secure_url(url: str) -> bool:
    """https, or plain http only to this machine (local tests and stand-ins)."""
    parts = urlsplit(url)
    return bool(parts.hostname) and (parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in LOOPBACK_HOSTS))


def with_path(url: str) -> str:
    """"/v1" is easy to forget: it is added to an address without a path."""
    parts = urlsplit(url)
    return f"{url}/v1" if parts.hostname and not parts.path else url


def parse_languages(value: str | list[str]) -> tuple[str, ...]:
    """'en, fr' or ['en', 'fr'] -> ('en', 'fr'). Unknown codes are rejected: they end up in file paths."""
    items = value.split(",") if isinstance(value, str) else value
    codes: list[str] = []
    for item in items:
        code = str(item).strip().lower()
        if not code:
            continue
        if code not in LANGUAGES:
            raise ConfigError(f"Unknown language {code!r}. Supported: {', '.join(LANGUAGES)}")
        if code not in codes:
            codes.append(code)
    return tuple(codes)


class Env:
    """Reads typed values from environment variables. An empty variable counts as not set."""

    def __init__(self, values: Mapping[str, str]) -> None:
        self._values = values

    def is_set(self, name: str) -> bool:
        return bool(self.text(name))

    def text(self, name: str, default: str = "") -> str:
        return self._values.get(name, "").strip() or default

    def number(self, name: str, default: int) -> int:
        raw = self.text(name)
        if not raw:
            return default
        try:
            return int(raw)
        except ValueError as exc:
            raise ConfigError(f"{name} must be a whole number, got {raw!r}") from exc

    def choice(self, name: str, default: str, options: tuple[str, ...]) -> str:
        value = self.text(name, default).lower()
        if value not in options:
            raise ConfigError(f"{name} must be one of: {', '.join(options)}")
        return value

    def items(self, name: str, default: str = "", *, lower: bool = False) -> tuple[str, ...]:
        """Several values separated by commas."""
        text = self.text(name, default)
        return tuple(item.strip() for item in (text.lower() if lower else text).split(",") if item.strip())

    def flag(self, name: str, default: bool) -> bool:
        return self.text(name, str(default)).lower() in ("1", "true", "yes")

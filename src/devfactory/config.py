"""All settings come from environment variables, so the same code runs on a laptop or the server."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

PROVIDERS = ("mock", "ollama", "anthropic", "openai", "azure")
SANDBOX_MODES = ("off", "local", "docker")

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

LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")


class ConfigError(RuntimeError):
    pass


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


@dataclass(frozen=True)
class Settings:
    provider: str = "mock"
    model_strong: str = ""  # analyst, coder, testers
    model_fast: str = ""  # documentation, translation
    ollama_url: str = "http://127.0.0.1:11434/v1"
    reasoning_effort: str = ""  # optional, e.g. "none" to skip "thinking" on Ollama reasoning models
    max_output_tokens: int = 16_000
    request_timeout_seconds: int = 1800
    max_tokens_per_job: int = 600_000
    max_fix_rounds: int = 2
    doc_language: str = "es"
    translate_to: tuple[str, ...] = ("en",)
    sandbox: str = "off"
    sandbox_image: str = "devfactory-sandbox:latest"
    sandbox_timeout_seconds: int = 180
    data_dir: Path = Path("workspace/devfactory")
    host: str = "127.0.0.1"
    port: int = 8080
    api_token: str = ""
    enabled: bool = True

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        env = os.environ if env is None else env
        defaults = cls()

        def text(name: str, default: str) -> str:
            return env.get(name, "").strip() or default

        def number(name: str, default: int) -> int:
            raw = env.get(name, "").strip()
            if not raw:
                return default
            try:
                return int(raw)
            except ValueError as exc:
                raise ConfigError(f"{name} must be a whole number, got {raw!r}") from exc

        provider = text("DEVFACTORY_PROVIDER", defaults.provider).lower()
        if provider not in PROVIDERS:
            raise ConfigError(f"DEVFACTORY_PROVIDER must be one of: {', '.join(PROVIDERS)}")
        sandbox = text("DEVFACTORY_SANDBOX", defaults.sandbox).lower()
        if sandbox not in SANDBOX_MODES:
            raise ConfigError(f"DEVFACTORY_SANDBOX must be one of: {', '.join(SANDBOX_MODES)}")
        doc_language = parse_languages(text("DEVFACTORY_DOC_LANGUAGE", defaults.doc_language))[0]
        translate_to = env.get("DEVFACTORY_TRANSLATE_TO")

        return cls(
            provider=provider,
            model_strong=text("DEVFACTORY_MODEL_STRONG", ""),
            model_fast=text("DEVFACTORY_MODEL_FAST", ""),
            ollama_url=text("DEVFACTORY_OLLAMA_URL", defaults.ollama_url),
            reasoning_effort=text("DEVFACTORY_REASONING_EFFORT", ""),
            max_output_tokens=number("DEVFACTORY_MAX_OUTPUT_TOKENS", defaults.max_output_tokens),
            request_timeout_seconds=number("DEVFACTORY_REQUEST_TIMEOUT", defaults.request_timeout_seconds),
            max_tokens_per_job=number("DEVFACTORY_MAX_TOKENS_PER_JOB", defaults.max_tokens_per_job),
            max_fix_rounds=number("DEVFACTORY_MAX_FIX_ROUNDS", defaults.max_fix_rounds),
            doc_language=doc_language,
            translate_to=defaults.translate_to if translate_to is None else parse_languages(translate_to),
            sandbox=sandbox,
            sandbox_image=text("DEVFACTORY_SANDBOX_IMAGE", defaults.sandbox_image),
            sandbox_timeout_seconds=number("DEVFACTORY_SANDBOX_TIMEOUT", defaults.sandbox_timeout_seconds),
            data_dir=Path(text("DEVFACTORY_DATA_DIR", str(defaults.data_dir))),
            host=text("DEVFACTORY_HOST", defaults.host),
            port=number("DEVFACTORY_PORT", defaults.port),
            api_token=text("DEVFACTORY_API_TOKEN", ""),
            enabled=text("DEVFACTORY_ENABLED", "true").lower() in ("1", "true", "yes"),
        )

    def check_server(self) -> None:
        """Refuse to expose an unsafe server to the network."""
        if self.host in LOOPBACK_HOSTS:
            return
        if len(self.api_token) < 24:
            raise ConfigError("DEVFACTORY_API_TOKEN (24+ characters) is required when listening beyond localhost.")
        if self.sandbox == "local":
            raise ConfigError("DEVFACTORY_SANDBOX=local runs generated code unprotected: use 'docker' or 'off'.")

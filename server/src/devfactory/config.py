"""All settings come from environment variables, so the same code runs on a laptop or the server."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

PROVIDERS = ("mock", "vllm", "anthropic", "openai", "azure", "foundry")
FOUNDRY_APIS = ("openai", "anthropic")
# service: the server has its own Foundry credentials; user: every request brings the signed-in
# developer's Foundry token and the server keeps no Foundry secret; mixed: both.
FOUNDRY_AUTHS = ("service", "user", "mixed")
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


def secure_url(url: str) -> bool:
    """https, or plain http only to this machine (local tests and stand-ins)."""
    return url.startswith("https://") or any(url.startswith(f"http://{h}") for h in ("127.0.0.1", "localhost", "[::1]"))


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


def _vllm_url(url: str) -> str:
    """The base address of vLLM's API. "/v1" is easy to forget, so it is added to a bare address."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ConfigError(f"DEVFACTORY_VLLM_URL must look like http://server:8000/v1, got {url!r}")
    url = url.rstrip("/")
    return url if parts.path.strip("/") else url + "/v1"


@dataclass(frozen=True)
class Settings:
    provider: str = "mock"
    model_strong: str = ""  # analyst, coder, testers
    model_fast: str = ""  # documentation, translation
    vllm_url: str = "http://127.0.0.1:8000/v1"  # its key, if it has one, is VLLM_API_KEY
    foundry_url: str = ""  # e.g. https://<company>.palantirfoundry.com
    foundry_api: str = "openai"  # which proxy of Foundry: "openai" (GPT models) or "anthropic" (Claude models)
    foundry_auth: str = "service"
    foundry_whoami_path: str = "/api/v2/admin/users/getCurrent"  # checks a user's token; "" = do not check
    foundry_oauth_client_id: str = ""  # public client (PKCE, no secret) the IDE uses to sign in
    foundry_oauth_scopes: str = "api:use-language-models-execute api:admin-read offline_access"
    foundry_oauth_redirect_uri: str = "http://127.0.0.1:51789/callback"  # must match the Foundry application
    assist_concurrency: int = 4
    max_request_bytes: int = 4_000_000
    max_context_chars: int = 400_000
    reasoning_effort: str = ""  # optional, e.g. "none" to skip the "thinking" of a reasoning model on vLLM
    max_output_tokens: int = 16_000  # 0 = no limit of ours: on vLLM, whatever is left of the context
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
        foundry_api = text("DEVFACTORY_FOUNDRY_API", defaults.foundry_api).lower()
        if foundry_api not in FOUNDRY_APIS:
            raise ConfigError(f"DEVFACTORY_FOUNDRY_API must be one of: {', '.join(FOUNDRY_APIS)}")
        foundry_auth = text("DEVFACTORY_FOUNDRY_AUTH", defaults.foundry_auth).lower()
        if foundry_auth not in FOUNDRY_AUTHS:
            raise ConfigError(f"DEVFACTORY_FOUNDRY_AUTH must be one of: {', '.join(FOUNDRY_AUTHS)}")
        doc_language = parse_languages(text("DEVFACTORY_DOC_LANGUAGE", defaults.doc_language))[0]
        translate_to = env.get("DEVFACTORY_TRANSLATE_TO")

        return cls(
            provider=provider,
            model_strong=text("DEVFACTORY_MODEL_STRONG", ""),
            model_fast=text("DEVFACTORY_MODEL_FAST", ""),
            vllm_url=_vllm_url(text("DEVFACTORY_VLLM_URL", defaults.vllm_url)),
            foundry_url=text("DEVFACTORY_FOUNDRY_URL", ""),
            foundry_api=foundry_api,
            foundry_auth=foundry_auth,
            # Present but empty means "do not check": only for trying it on localhost.
            foundry_whoami_path=env.get("DEVFACTORY_FOUNDRY_WHOAMI_PATH", defaults.foundry_whoami_path).strip(),
            foundry_oauth_client_id=text("DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID", ""),
            foundry_oauth_scopes=text("DEVFACTORY_FOUNDRY_OAUTH_SCOPES", defaults.foundry_oauth_scopes),
            foundry_oauth_redirect_uri=text("DEVFACTORY_FOUNDRY_OAUTH_REDIRECT_URI", defaults.foundry_oauth_redirect_uri),
            assist_concurrency=number("DEVFACTORY_ASSIST_CONCURRENCY", defaults.assist_concurrency),
            max_request_bytes=number("DEVFACTORY_MAX_REQUEST_BYTES", defaults.max_request_bytes),
            max_context_chars=number("DEVFACTORY_MAX_CONTEXT_CHARS", defaults.max_context_chars),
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

    @property
    def accepts_user_tokens(self) -> bool:
        return self.foundry_auth in ("user", "mixed")

    @property
    def accepts_service_callers(self) -> bool:
        return self.foundry_auth in ("service", "mixed")

    def check_server(self) -> None:
        """Refuse to expose an unsafe server to the network."""
        if self.accepts_user_tokens and not secure_url(self.foundry_url):
            raise ConfigError("DEVFACTORY_FOUNDRY_AUTH=user needs DEVFACTORY_FOUNDRY_URL (https://...).")
        if self.host in LOOPBACK_HOSTS:
            return
        if self.accepts_service_callers and len(self.api_token) < 24:
            raise ConfigError("DEVFACTORY_API_TOKEN (24+ characters) is required when listening beyond localhost.")
        if self.accepts_user_tokens and not self.foundry_whoami_path:
            raise ConfigError("Beyond localhost, user tokens must be checked: set DEVFACTORY_FOUNDRY_WHOAMI_PATH.")
        if self.sandbox == "local":
            raise ConfigError("DEVFACTORY_SANDBOX=local runs generated code unprotected: use 'docker' or 'off'.")

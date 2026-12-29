"""All settings come from environment variables, so the same code runs on a laptop or the server.

The settings are grouped: how the server listens and limits work (Settings), one group per model backend
(PalantirSettings, LocalSettings) and the company sign-in (SignInSettings). The groups of the modes that are
not in use may stay filled in: DEVFACTORY_MODE alone decides which one works.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from urllib.parse import urlsplit

MODES = ("demo", "local", "palantir")
PALANTIR_APIS = ("openai", "anthropic")
FILL_FORMATS = ("qwen", "deepseek", "starcoder")  # the families of models devfactory.fill knows
SANDBOX_MODES = ("off", "local", "docker")
MIN_API_TOKEN_CHARS = 24
MIN_GUIDE_CHARS = 4_000
CHARS_PER_TOKEN = 2  # of code, prudently: what does not fit is lost without a warning in some model servers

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

# Variables of earlier versions. Ignoring them would start the server in a mode nobody asked for.
RETIRED_VARIABLES = {
    "DEVFACTORY_PROVIDER": "DEVFACTORY_MODE (demo, local or palantir)",
    "DEVFACTORY_MODEL_STRONG": "DEVFACTORY_PALANTIR_MODEL_STRONG or DEVFACTORY_LOCAL_MODEL_STRONG",
    "DEVFACTORY_MODEL_FAST": "DEVFACTORY_PALANTIR_MODEL_FAST or DEVFACTORY_LOCAL_MODEL_FAST",
    "DEVFACTORY_OLLAMA_URL": "DEVFACTORY_LOCAL_URL",
    "DEVFACTORY_VLLM_URL": "DEVFACTORY_LOCAL_URL",
    "DEVFACTORY_FOUNDRY_URL": "DEVFACTORY_PALANTIR_URL",
    "DEVFACTORY_FOUNDRY_API": "DEVFACTORY_PALANTIR_API",
    "DEVFACTORY_FOUNDRY_AUTH": "DEVFACTORY_SIGNIN_ISSUER (developers sign in with their company account)",
    "DEVFACTORY_FOUNDRY_OAUTH_CLIENT_ID": "DEVFACTORY_SIGNIN_CLIENT_ID",
}


class ConfigError(RuntimeError):
    """The server is not set up correctly. The message says what to change and holds no secret."""


def is_secure_url(url: str) -> bool:
    """https, or plain http only to this machine (local tests and stand-ins)."""
    parts = urlsplit(url)
    return bool(parts.hostname) and (parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in LOOPBACK_HOSTS))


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


@dataclass(frozen=True)
class ModelNames:
    """The two models of a backend: "strong" for code, "fast" for prose."""

    strong: str = ""
    fast_or_none: str = ""

    @property
    def fast(self) -> str:
        return self.fast_or_none or self.strong

    @classmethod
    def from_env(cls, env: Env, prefix: str) -> ModelNames:
        return cls(env.text(f"{prefix}_MODEL_STRONG"), env.text(f"{prefix}_MODEL_FAST"))


@dataclass(frozen=True)
class PalantirSettings:
    """Palantir Foundry, always with the server's own credentials: a token, or a client id and secret."""

    url: str = ""  # e.g. https://<company>.palantirfoundry.com
    api: str = "openai"  # which of its proxies: "openai" (GPT models) or "anthropic" (Claude models)
    models: ModelNames = ModelNames()  # model RIDs from the Model Catalog
    token: str = field(default="", repr=False)
    client_id: str = ""
    client_secret: str = field(default="", repr=False)
    reserve_model: str = ""  # answers when the others fail

    @classmethod
    def from_env(cls, env: Env) -> PalantirSettings:
        prefix = "DEVFACTORY_PALANTIR"
        return cls(
            url=env.text(f"{prefix}_URL").rstrip("/"),
            api=env.choice(f"{prefix}_API", cls.api, PALANTIR_APIS),
            models=ModelNames.from_env(env, prefix),
            token=env.text(f"{prefix}_TOKEN"),
            client_id=env.text(f"{prefix}_CLIENT_ID"),
            client_secret=env.text(f"{prefix}_CLIENT_SECRET"),
            reserve_model=env.text(f"{prefix}_MODEL_RESERVE"),
        )

    def check(self) -> None:
        if not is_secure_url(self.url):
            raise ConfigError("Set DEVFACTORY_PALANTIR_URL to your Foundry address, starting with https://")
        if not self.models.strong:
            raise ConfigError("Set DEVFACTORY_PALANTIR_MODEL_STRONG to a model RID from Foundry's Model Catalog.")
        if not self.token and not (self.client_id and self.client_secret):
            raise ConfigError(
                "Set the server's Palantir credentials: DEVFACTORY_PALANTIR_CLIENT_ID and "
                "DEVFACTORY_PALANTIR_CLIENT_SECRET, or DEVFACTORY_PALANTIR_TOKEN."
            )


def with_path(url: str) -> str:
    """"/v1" is easy to forget: it is added to an address without a path."""
    parts = urlsplit(url)
    return f"{url}/v1" if parts.hostname and not parts.path else url


@dataclass(frozen=True)
class LocalSettings:
    """A model server with the OpenAI API: vLLM, or LM Studio, llama.cpp, Ollama..."""

    url: str = "http://127.0.0.1:8000/v1"  # vLLM's default address
    models: ModelNames = ModelNames()
    api_key: str = field(default="", repr=False)  # only if the model server asks for one
    reserve_model: str = ""  # answers when the others fail
    reserve_url_or_none: str = ""  # its server, if it is another one
    reserve_api_key: str = field(default="", repr=False)

    @property
    def reserve_url(self) -> str:
        return self.reserve_url_or_none or self.url

    @classmethod
    def from_env(cls, env: Env) -> LocalSettings:
        prefix = "DEVFACTORY_LOCAL"
        other_server = env.is_set(f"{prefix}_RESERVE_URL")
        return cls(
            url=with_path(env.text(f"{prefix}_URL", cls.url).rstrip("/")),
            models=ModelNames.from_env(env, prefix),
            api_key=env.text(f"{prefix}_API_KEY"),
            reserve_model=env.text(f"{prefix}_MODEL_RESERVE"),
            reserve_url_or_none=with_path(env.text(f"{prefix}_RESERVE_URL").rstrip("/")) if other_server else "",
            reserve_api_key=env.text(f"{prefix}_RESERVE_API_KEY", "" if other_server else env.text(f"{prefix}_API_KEY")),  # a key never goes to another server
        )

    def check(self) -> None:
        parts = urlsplit(self.url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ConfigError("DEVFACTORY_LOCAL_URL must be an address such as http://127.0.0.1:8000/v1")
        if not self.models.strong:
            raise ConfigError("Set DEVFACTORY_LOCAL_MODEL_STRONG to the name of a model of your local server.")
        reserve = urlsplit(self.reserve_url)
        if reserve.scheme not in ("http", "https") or not reserve.hostname:
            raise ConfigError("DEVFACTORY_LOCAL_RESERVE_URL must be an address such as http://127.0.0.1:8001/v1")
        if self.reserve_url_or_none and not self.reserve_model:
            raise ConfigError("Set DEVFACTORY_LOCAL_MODEL_RESERVE to the name of the model of DEVFACTORY_LOCAL_RESERVE_URL.")


@dataclass(frozen=True)
class FillSettings:
    """A small model made to complete code (devfactory.fill), in any server with the OpenAI API. It works in every mode."""

    url: str = LocalSettings.url
    model: str = ""  # none: the "fast" model of the mode completes the code
    format_or_auto: str = "auto"
    api_key: str = field(default="", repr=False)

    @classmethod
    def from_env(cls, env: Env, local: LocalSettings) -> FillSettings:
        prefix = "DEVFACTORY_COMPLETION"
        own_server = env.is_set(f"{prefix}_URL")
        return cls(
            url=with_path(env.text(f"{prefix}_URL").rstrip("/")) if own_server else local.url,
            model=env.text(f"{prefix}_MODEL"),
            format_or_auto=env.choice(f"{prefix}_FORMAT", cls.format_or_auto, ("auto", *FILL_FORMATS)),
            api_key=env.text(f"{prefix}_API_KEY", "" if own_server else local.api_key),  # a key never goes to another server
        )

    @property
    def style(self) -> str:
        """How the model marks the gap: as it was set, or by its name. Empty if it is not known."""
        if self.format_or_auto != "auto":
            return self.format_or_auto
        return next((name for name in FILL_FORMATS if name in self.model.lower()), "")

    def check(self) -> None:
        parts = urlsplit(self.url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ConfigError("DEVFACTORY_COMPLETION_URL must be an address such as http://127.0.0.1:8001/v1")
        if not self.style:
            raise ConfigError(f"Set DEVFACTORY_COMPLETION_FORMAT to the family of the model that completes code: {', '.join(FILL_FORMATS)}.")


@dataclass(frozen=True)
class SignInSettings:
    """The developers' sign-in with their company account (OpenID Connect). Off if there is no issuer."""

    issuer: str = ""  # e.g. https://login.microsoftonline.com/<tenant id>/v2.0
    client_id: str = ""  # a public client (PKCE, no secret) registered with the issuer
    email_domains: tuple[str, ...] = ()
    scopes: str = "openid email profile offline_access"
    redirect_uri: str = "http://127.0.0.1:51789/callback"  # where the IDE listens; registered with the issuer

    @classmethod
    def from_env(cls, env: Env) -> SignInSettings:
        prefix = "DEVFACTORY_SIGNIN"
        domains = env.text(f"{prefix}_EMAIL_DOMAINS").lower().split(",")
        return cls(
            issuer=env.text(f"{prefix}_ISSUER").rstrip("/"),
            client_id=env.text(f"{prefix}_CLIENT_ID"),
            email_domains=tuple(d.strip().lstrip("@") for d in domains if d.strip()),
            scopes=env.text(f"{prefix}_SCOPES", cls.scopes),
            redirect_uri=env.text(f"{prefix}_REDIRECT_URI", cls.redirect_uri),
        )

    @property
    def enabled(self) -> bool:
        return bool(self.issuer)

    def check(self) -> None:
        if not self.enabled:
            return
        if not is_secure_url(self.issuer):
            raise ConfigError("DEVFACTORY_SIGNIN_ISSUER must start with https://")
        if not self.client_id:
            raise ConfigError("Set DEVFACTORY_SIGNIN_CLIENT_ID to the application registered for Patogramer.")
        if not self.email_domains:
            raise ConfigError("Set DEVFACTORY_SIGNIN_EMAIL_DOMAINS to your company's, e.g. company.com")


@dataclass(frozen=True)
class Settings:
    # Which models answer
    mode: str = "demo"
    palantir: PalantirSettings = PalantirSettings()
    local: LocalSettings = LocalSettings()
    filling: FillSettings = FillSettings()  # the model that completes code while typing, if there is one for that
    reasoning_effort: str = ""  # optional, e.g. "none" to skip "thinking" on some local models
    # Who can use the server
    sign_in: SignInSettings = SignInSettings()
    managers: tuple[str, ...] = ()  # the e-mails of who may see everybody's usage
    api_token: str = field(default="", repr=False)  # for GitHub Actions and the command line
    # Where it listens and keeps its data
    host: str = "127.0.0.1"
    port: int = 8080
    data_dir: Path = Path("workspace/devfactory")
    enabled: bool = True
    extensions_url: str = ""  # where the developers download the extensions, for the notice of a new version
    # Limits
    assist_concurrency: int = 4
    assist_per_person_or_auto: int = 0  # of those, the most one person may have at once
    max_request_bytes: int = 4_000_000
    max_context_chars: int = 400_000
    agent: bool = True  # the agent mode: the model works in a copy of the project, on the developer's computer
    mcp_allowed: tuple[str, ...] = ("*",)  # the MCP servers developers may connect: commands or addresses, or "*"
    tools: bool = True  # let the model ask the IDE to look at the project (devfactory.tools)
    web_pages: bool = True  # the agent may ask the developer to let it read a web page
    completions: bool = True  # let the IDEs complete code while the developer types (devfactory.completion)
    guide_chars: int = 60_000  # code read at a time for the project guide: it has to fit in the model
    max_output_tokens: int = 16_000
    fits_guide: bool = False  # nobody has set guide_chars: it is worked out from the context of a local model
    fits_output: bool = False  # the same, of max_output_tokens
    max_tokens_per_job: int = 600_000
    request_timeout_seconds: int = 1800
    # Full tasks
    keep_jobs_days: int = 90  # finished tasks are deleted after this; 0 keeps them for ever
    max_fix_rounds: int = 2
    doc_language: str = "es"
    translate_to: tuple[str, ...] = ("en",)
    sandbox: str = "off"
    sandbox_image: str = "devfactory-sandbox:latest"
    sandbox_timeout_seconds: int = 180

    @classmethod
    def from_env(cls, values: Mapping[str, str] | None = None) -> Settings:
        values = os.environ if values is None else values
        env = Env(values)
        for old, new in RETIRED_VARIABLES.items():
            if env.is_set(old):
                raise ConfigError(f"{old} is no longer used. Use {new} instead.")
        translate_to = values.get("DEVFACTORY_TRANSLATE_TO")  # present but empty means "no translations"
        local = LocalSettings.from_env(env)
        return cls(
            mode=env.choice("DEVFACTORY_MODE", cls.mode, MODES),
            palantir=PalantirSettings.from_env(env),
            local=local,
            filling=FillSettings.from_env(env, local),
            reasoning_effort=env.text("DEVFACTORY_REASONING_EFFORT"),
            sign_in=SignInSettings.from_env(env),
            managers=env.items("DEVFACTORY_MANAGERS", lower=True),
            api_token=env.text("DEVFACTORY_API_TOKEN"),
            host=env.text("DEVFACTORY_HOST", cls.host),
            port=env.number("DEVFACTORY_PORT", cls.port),
            data_dir=Path(env.text("DEVFACTORY_DATA_DIR", str(cls.data_dir))),
            enabled=env.flag("DEVFACTORY_ENABLED", cls.enabled),
            extensions_url=env.text("DEVFACTORY_EXTENSIONS_URL"),
            assist_concurrency=env.number("DEVFACTORY_ASSIST_CONCURRENCY", cls.assist_concurrency),
            assist_per_person_or_auto=env.number("DEVFACTORY_ASSIST_PER_PERSON", cls.assist_per_person_or_auto),
            max_request_bytes=env.number("DEVFACTORY_MAX_REQUEST_BYTES", cls.max_request_bytes),
            max_context_chars=env.number("DEVFACTORY_MAX_CONTEXT_CHARS", cls.max_context_chars),
            agent=env.flag("DEVFACTORY_AGENT", cls.agent),
            mcp_allowed=env.items("DEVFACTORY_MCP_ALLOWED", "*"),
            tools=env.flag("DEVFACTORY_TOOLS", cls.tools),
            web_pages=env.flag("DEVFACTORY_WEB_PAGES", cls.web_pages),
            completions=env.flag("DEVFACTORY_COMPLETIONS", cls.completions),
            guide_chars=env.number("DEVFACTORY_GUIDE_CHARS", cls.guide_chars),
            max_output_tokens=env.number("DEVFACTORY_MAX_OUTPUT_TOKENS", cls.max_output_tokens),
            fits_guide=not env.is_set("DEVFACTORY_GUIDE_CHARS"),
            fits_output=not env.is_set("DEVFACTORY_MAX_OUTPUT_TOKENS"),
            max_tokens_per_job=env.number("DEVFACTORY_MAX_TOKENS_PER_JOB", cls.max_tokens_per_job),
            request_timeout_seconds=env.number("DEVFACTORY_REQUEST_TIMEOUT", cls.request_timeout_seconds),
            keep_jobs_days=env.number("DEVFACTORY_KEEP_JOBS_DAYS", cls.keep_jobs_days),
            max_fix_rounds=env.number("DEVFACTORY_MAX_FIX_ROUNDS", cls.max_fix_rounds),
            doc_language=parse_languages(env.text("DEVFACTORY_DOC_LANGUAGE", cls.doc_language))[0],
            translate_to=cls.translate_to if translate_to is None else parse_languages(translate_to),
            sandbox=env.choice("DEVFACTORY_SANDBOX", cls.sandbox, SANDBOX_MODES),
            sandbox_image=env.text("DEVFACTORY_SANDBOX_IMAGE", cls.sandbox_image),
            sandbox_timeout_seconds=env.number("DEVFACTORY_SANDBOX_TIMEOUT", cls.sandbox_timeout_seconds),
        )

    @property
    def models(self) -> ModelNames:
        """The models of the mode in use."""
        return {"palantir": self.palantir.models, "local": self.local.models}.get(self.mode, ModelNames("demo", "demo fast"))

    @property
    def assist_per_person(self) -> int:
        """By default all but one, so there is always a place for somebody else. Without the company sign-in it cannot
        be told who is who, and nobody is limited."""
        if not self.sign_in.enabled:
            return self.assist_concurrency
        return self.assist_per_person_or_auto or max(1, self.assist_concurrency - 1)

    def fitted(self, context: int) -> Settings:
        """With the limits that fit in a model of `context` tokens (0: not known), except those set by hand."""
        if not context:
            return self
        output = min(self.max_output_tokens, max(500, context // 4)) if self.fits_output else self.max_output_tokens
        room = CHARS_PER_TOKEN * (context - output)
        guide = min(self.guide_chars, max(MIN_GUIDE_CHARS, room)) if self.fits_guide else self.guide_chars
        return replace(self, max_output_tokens=output, guide_chars=guide)

    @property
    def tool_chars(self) -> int:
        """How much the tools may bring into one conversation: a local model usually has a much smaller context."""
        readings = 1 if self.mode == "local" else 4
        return min(readings * self.guide_chars, self.max_context_chars)

    @property
    def listens_only_here(self) -> bool:
        return self.host in LOOPBACK_HOSTS

    def check_server(self) -> None:
        """Refuse to start half configured, or to expose an unsafe server to the network."""
        self.sign_in.check()
        if self.managers and not self.sign_in.enabled:
            raise ConfigError("DEVFACTORY_MANAGERS needs the company sign-in: without it nobody has an e-mail address.")
        if self.extensions_url and not is_secure_url(self.extensions_url):
            raise ConfigError("DEVFACTORY_EXTENSIONS_URL must start with https://")
        if self.guide_chars < MIN_GUIDE_CHARS:
            raise ConfigError(f"DEVFACTORY_GUIDE_CHARS must be {MIN_GUIDE_CHARS} or more.")
        if self.keep_jobs_days < 0:
            raise ConfigError("DEVFACTORY_KEEP_JOBS_DAYS must be 0 (for ever) or more.")
        if self.assist_per_person_or_auto < 0:
            raise ConfigError("DEVFACTORY_ASSIST_PER_PERSON must be 0 (all but one) or more.")
        if self.listens_only_here:
            return
        if self.api_token and len(self.api_token) < MIN_API_TOKEN_CHARS:
            raise ConfigError(f"DEVFACTORY_API_TOKEN must have {MIN_API_TOKEN_CHARS} characters or more.")
        if not self.sign_in.enabled and self.mode != "demo":
            raise ConfigError(
                "Beyond this machine, developers must sign in with their company account: set DEVFACTORY_SIGNIN_ISSUER, "
                "DEVFACTORY_SIGNIN_CLIENT_ID and DEVFACTORY_SIGNIN_EMAIL_DOMAINS."
            )
        if not self.sign_in.enabled and not self.api_token:
            raise ConfigError("Beyond this machine, set up the company sign-in or DEVFACTORY_API_TOKEN.")
        if self.sandbox == "local":
            raise ConfigError("DEVFACTORY_SANDBOX=local runs generated code unprotected: use 'docker' or 'off'.")

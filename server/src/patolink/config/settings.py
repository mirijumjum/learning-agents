"""All the settings of the server."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path

from patolink.config.backends import FillSettings, LocalSettings, ModelNames, PalantirSettings
from patolink.config.company import SignInSettings, TeamsSettings
from patolink.config.env import LOOPBACK_HOSTS, ConfigError, Env, is_secure_url, old_names, parse_languages

MODES = ("demo", "local", "palantir")
SANDBOX_MODES = ("off", "local", "docker")
MIN_API_TOKEN_CHARS = 24
MIN_GUIDE_CHARS = 4_000
CHARS_PER_TOKEN = 2  # of code, prudently: what does not fit is lost without a warning in some model servers
# Variables of earlier versions. Ignoring them would start the server in a mode nobody asked for.
RETIRED_VARIABLES = {
    "PATOLINK_PROVIDER": "PATOLINK_MODE (demo, local or palantir)",
    "PATOLINK_MODEL_STRONG": "PATOLINK_PALANTIR_MODEL_STRONG or PATOLINK_LOCAL_MODEL_STRONG",
    "PATOLINK_MODEL_FAST": "PATOLINK_PALANTIR_MODEL_FAST or PATOLINK_LOCAL_MODEL_FAST",
    "PATOLINK_OLLAMA_URL": "PATOLINK_LOCAL_URL",
    "PATOLINK_VLLM_URL": "PATOLINK_LOCAL_URL",
    "PATOLINK_FOUNDRY_URL": "PATOLINK_PALANTIR_URL",
    "PATOLINK_FOUNDRY_API": "PATOLINK_PALANTIR_API",
    "PATOLINK_FOUNDRY_AUTH": "PATOLINK_SIGNIN_ISSUER (developers sign in with their company account)",
    "PATOLINK_FOUNDRY_OAUTH_CLIENT_ID": "PATOLINK_SIGNIN_CLIENT_ID",
}


def default_data_dir() -> Path:
    """The folder of the data, or the one it had when the server was called DevFactory, if only that one exists."""
    old = Settings.data_dir.with_name("devfactory")
    return old if old.is_dir() and not Settings.data_dir.exists() else Settings.data_dir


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
    teams: TeamsSettings = TeamsSettings()
    managers: tuple[str, ...] = ()  # the e-mails of who may see everybody's usage
    api_token: str = field(default="", repr=False)  # for GitHub Actions and the command line
    # Where it listens and keeps its data
    host: str = "127.0.0.1"
    port: int = 8080
    data_dir: Path = Path("workspace/patolink")
    enabled: bool = True
    extensions_url: str = ""  # where the developers download the extensions, for the notice of a new version
    # Limits
    assist_concurrency: int = 4
    assist_per_person_or_auto: int = 0  # of those, the most one person may have at once
    max_request_bytes: int = 4_000_000
    max_context_chars: int = 400_000
    agent: bool = True  # the agent mode: the model works in a copy of the project, on the developer's computer
    mcp_allowed: tuple[str, ...] = ("*",)  # the MCP servers developers may connect: commands or addresses, or "*"
    tools: bool = True  # let the model ask the IDE to look at the project (patolink.tools)
    web_pages: bool = True  # the agent may ask the developer to let it read a web page
    vision: bool = False  # the strong and the fast model take images: the agent sees the pages of the applications it tries
    completions: bool = True  # let the IDEs complete code while the developer types (patolink.completion)
    documents: bool = True  # make Excel, Word, PDF and PowerPoint files on request (patolink.documents)
    documents_logo: str = ""  # the company's, a PNG or JPEG file
    documents_colors: tuple[str, ...] = ()  # the company's: the one of the headings, and then the ones of the charts
    pptx_template: str = ""  # the company's .pptx, for the look of the presentations
    docx_template: str = ""  # the company's .docx, for the look of the Word documents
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
    sandbox_image: str = "patolink-sandbox:latest"
    sandbox_timeout_seconds: int = 180

    @classmethod
    def from_env(cls, values: Mapping[str, str] | None = None) -> Settings:
        values = os.environ if values is None else values
        values = {**values, **old_names(values)}
        env = Env(values)
        for old, new in RETIRED_VARIABLES.items():
            if env.is_set(old):
                raise ConfigError(f"{old} is no longer used. Use {new} instead.")
        translate_to = values.get("PATOLINK_TRANSLATE_TO")  # present but empty means "no translations"
        local = LocalSettings.from_env(env)
        return cls(
            mode=env.choice("PATOLINK_MODE", cls.mode, MODES),
            palantir=PalantirSettings.from_env(env),
            local=local,
            filling=FillSettings.from_env(env, local),
            reasoning_effort=env.text("PATOLINK_REASONING_EFFORT"),
            sign_in=SignInSettings.from_env(env),
            teams=TeamsSettings.from_env(env),
            managers=env.items("PATOLINK_MANAGERS", lower=True),
            api_token=env.text("PATOLINK_API_TOKEN"),
            host=env.text("PATOLINK_HOST", cls.host),
            port=env.number("PATOLINK_PORT", cls.port),
            data_dir=Path(env.text("PATOLINK_DATA_DIR") or default_data_dir()),
            enabled=env.flag("PATOLINK_ENABLED", cls.enabled),
            extensions_url=env.text("PATOLINK_EXTENSIONS_URL"),
            assist_concurrency=env.number("PATOLINK_ASSIST_CONCURRENCY", cls.assist_concurrency),
            assist_per_person_or_auto=env.number("PATOLINK_ASSIST_PER_PERSON", cls.assist_per_person_or_auto),
            max_request_bytes=env.number("PATOLINK_MAX_REQUEST_BYTES", cls.max_request_bytes),
            max_context_chars=env.number("PATOLINK_MAX_CONTEXT_CHARS", cls.max_context_chars),
            agent=env.flag("PATOLINK_AGENT", cls.agent),
            mcp_allowed=env.items("PATOLINK_MCP_ALLOWED", "*"),
            tools=env.flag("PATOLINK_TOOLS", cls.tools),
            web_pages=env.flag("PATOLINK_WEB_PAGES", cls.web_pages),
            vision=env.flag("PATOLINK_VISION", cls.vision),
            completions=env.flag("PATOLINK_COMPLETIONS", cls.completions),
            documents=env.flag("PATOLINK_DOCUMENTS", cls.documents),
            documents_logo=env.text("PATOLINK_DOCUMENTS_LOGO"),
            documents_colors=env.items("PATOLINK_DOCUMENTS_COLORS"),
            pptx_template=env.text("PATOLINK_PPTX_TEMPLATE"),
            docx_template=env.text("PATOLINK_DOCX_TEMPLATE"),
            guide_chars=env.number("PATOLINK_GUIDE_CHARS", cls.guide_chars),
            max_output_tokens=env.number("PATOLINK_MAX_OUTPUT_TOKENS", cls.max_output_tokens),
            fits_guide=not env.is_set("PATOLINK_GUIDE_CHARS"),
            fits_output=not env.is_set("PATOLINK_MAX_OUTPUT_TOKENS"),
            max_tokens_per_job=env.number("PATOLINK_MAX_TOKENS_PER_JOB", cls.max_tokens_per_job),
            request_timeout_seconds=env.number("PATOLINK_REQUEST_TIMEOUT", cls.request_timeout_seconds),
            keep_jobs_days=env.number("PATOLINK_KEEP_JOBS_DAYS", cls.keep_jobs_days),
            max_fix_rounds=env.number("PATOLINK_MAX_FIX_ROUNDS", cls.max_fix_rounds),
            doc_language=parse_languages(env.text("PATOLINK_DOC_LANGUAGE", cls.doc_language))[0],
            translate_to=cls.translate_to if translate_to is None else parse_languages(translate_to),
            sandbox=env.choice("PATOLINK_SANDBOX", cls.sandbox, SANDBOX_MODES),
            sandbox_image=env.text("PATOLINK_SANDBOX_IMAGE", cls.sandbox_image),
            sandbox_timeout_seconds=env.number("PATOLINK_SANDBOX_TIMEOUT", cls.sandbox_timeout_seconds),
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
        self.teams.check()
        self._check_people()
        self._check_files()
        self._check_limits()
        if not self.listens_only_here:
            self._check_network()

    def _check_people(self) -> None:
        if self.teams.enabled and not self.sign_in.email_domains:
            raise ConfigError("The bot of Teams only answers the people of the company: set PATOLINK_SIGNIN_EMAIL_DOMAINS.")
        if self.managers and not self.sign_in.enabled:
            raise ConfigError("PATOLINK_MANAGERS needs the company sign-in: without it nobody has an e-mail address.")

    def _check_files(self) -> None:
        if self.extensions_url and not is_secure_url(self.extensions_url):
            raise ConfigError("PATOLINK_EXTENSIONS_URL must start with https://")
        for name, path in (("PPTX_TEMPLATE", self.pptx_template), ("DOCX_TEMPLATE", self.docx_template), ("DOCUMENTS_LOGO", self.documents_logo)):
            if path and not Path(path).is_file():
                raise ConfigError(f"PATOLINK_{name}: there is no file {path}")

    def _check_limits(self) -> None:
        if self.guide_chars < MIN_GUIDE_CHARS:
            raise ConfigError(f"PATOLINK_GUIDE_CHARS must be {MIN_GUIDE_CHARS} or more.")
        if self.keep_jobs_days < 0:
            raise ConfigError("PATOLINK_KEEP_JOBS_DAYS must be 0 (for ever) or more.")
        if self.assist_per_person_or_auto < 0:
            raise ConfigError("PATOLINK_ASSIST_PER_PERSON must be 0 (all but one) or more.")

    def _check_network(self) -> None:
        """Beyond this machine, only people of the company, or whoever has the token, may come in."""
        if self.api_token and len(self.api_token) < MIN_API_TOKEN_CHARS:
            raise ConfigError(f"PATOLINK_API_TOKEN must have {MIN_API_TOKEN_CHARS} characters or more.")
        if not self.sign_in.enabled and self.mode != "demo":
            raise ConfigError(
                "Beyond this machine, developers must sign in with their company account: set PATOLINK_SIGNIN_ISSUER, "
                "PATOLINK_SIGNIN_CLIENT_ID and PATOLINK_SIGNIN_EMAIL_DOMAINS."
            )
        if not self.sign_in.enabled and not self.api_token:
            raise ConfigError("Beyond this machine, set up the company sign-in or PATOLINK_API_TOKEN.")
        if self.sandbox == "local":
            raise ConfigError("PATOLINK_SANDBOX=local runs generated code unprotected: use 'docker' or 'off'.")

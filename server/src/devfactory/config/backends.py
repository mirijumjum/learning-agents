"""The model backends: one group of settings for each."""

from __future__ import annotations

from dataclasses import dataclass, field
from urllib.parse import urlsplit

from devfactory.config.env import ConfigError, Env, is_secure_url, with_path

PALANTIR_APIS = ("openai", "anthropic")
FILL_FORMATS = ("qwen", "deepseek", "starcoder")  # the families of models devfactory.fill knows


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

"""The company's accounts: the sign-in of the developers and the bot of Teams."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from devfactory.config.env import ConfigError, Env, is_secure_url

_GUID = re.compile(r"[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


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
class TeamsSettings:
    """The bot of Microsoft Teams (devfactory.teams). Off if there is no app."""

    app_id: str = ""  # of the application registered in Entra, which is also the bot
    tenant_id: str = ""  # of the company
    certificate: str = ""  # a PEM file with the key and the certificate of the application
    link_url: str = ""  # this server, as the PCs reach it: for the links of the documents
    search: bool = False  # find documents of the company in SharePoint, with the permissions of who asks
    # Microsoft's addresses. Only the tests change them.
    graph_url: str = "https://graph.microsoft.com"
    login_url: str = "https://login.microsoftonline.com"
    metadata_url: str = "https://login.botframework.com/v1/.well-known/openidconfiguration"
    file_hosts: tuple[str, ...] = (".sharepoint.com",)

    @classmethod
    def from_env(cls, env: Env) -> TeamsSettings:
        prefix = "DEVFACTORY_TEAMS"
        return cls(
            app_id=env.text(f"{prefix}_APP_ID"),
            tenant_id=env.text(f"{prefix}_TENANT_ID"),
            certificate=env.text(f"{prefix}_CERTIFICATE"),
            link_url=env.text(f"{prefix}_LINK_URL").rstrip("/"),
            search=env.flag(f"{prefix}_SEARCH", cls.search),
        )

    @property
    def enabled(self) -> bool:
        return bool(self.app_id)

    @property
    def resource(self) -> str:
        """How Entra calls the application: the token of a person that Teams brings is for it."""
        return f"api://botid-{self.app_id}"

    def check_ids(self) -> None:
        for name, value in (("APP_ID", self.app_id), ("TENANT_ID", self.tenant_id)):
            if not _GUID.fullmatch(value):
                raise ConfigError(f"DEVFACTORY_TEAMS_{name} must be an identifier such as 11111111-2222-3333-4444-555555555555")

    def check(self) -> None:
        if not self.enabled:
            return
        self.check_ids()
        if not Path(self.certificate or "-").is_file():
            raise ConfigError(f"DEVFACTORY_TEAMS_CERTIFICATE: there is no file {self.certificate!r}. `devfactory teams certificate` makes one.")
        if not is_secure_url(self.link_url):
            raise ConfigError("DEVFACTORY_TEAMS_LINK_URL must be the address of this server on the PCs: https://...")

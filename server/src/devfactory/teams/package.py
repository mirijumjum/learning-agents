"""What has to be prepared once: the certificate of the bot, and the app to upload to Teams."""

from __future__ import annotations

import datetime as dt
import json
import os
import uuid
import zipfile
from importlib import resources
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from devfactory.config import ConfigError, TeamsSettings

MANIFEST = "1.31"
APPS = uuid.UUID("5b0c5d0e-7f0c-4b7e-9d1d-2f1a4c6e8b90")
# Until this day Teams rejects an app that asks for this permission. From 1 March 2027, files need it.
FILES_PERMISSION_FROM = dt.date(2027, 1, 15)
CERTIFICATE_DAYS = 365


def make_certificate(folder: Path, name: str = "DevFactory for Teams") -> tuple[Path, Path]:
    """The secret one, for the server, and the public one, to upload to Entra."""
    secret, public = folder / "teams.pem", folder / "teams.cer"
    for path in (secret, public):
        if path.exists():
            raise ConfigError(f"{path} already exists: the bot may be using it.")
    folder.mkdir(parents=True, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    who, now = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)]), dt.datetime.now(dt.timezone.utc)
    certificate = (
        x509.CertificateBuilder().subject_name(who).issuer_name(who).public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5)).not_valid_after(now + dt.timedelta(days=CERTIFICATE_DAYS)).sign(key, hashes.SHA256())
    )  # fmt: skip
    pem = certificate.public_bytes(serialization.Encoding.PEM)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    # Never readable by others, not even for a moment.
    with os.fdopen(os.open(secret, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
        file.write(private + pem)
    public.write_bytes(pem)
    return secret, public


def manifest(settings: TeamsSettings, *, name: str, company: str, website: str, privacy: str, terms: str, version: str, today: dt.date) -> dict:
    for address in (website, privacy, terms):
        if not address.startswith("https://"):
            raise ConfigError(f"Teams only takes addresses that begin with https://, not {address!r}")
    app = {
        "$schema": f"https://developer.microsoft.com/json-schemas/teams/v{MANIFEST}/MicrosoftTeams.schema.json",
        "manifestVersion": MANIFEST,
        "version": version,
        "id": str(uuid.uuid5(APPS, settings.app_id)),  # always the same, so a new version replaces the old one
        "developer": {"name": company[:32], "websiteUrl": website, "privacyUrl": privacy, "termsOfUseUrl": terms},
        "name": {"short": name[:30], "full": name[:100]},
        "description": {
            "short": "Preguntas y documentos: Excel, Word, PDF y PowerPoint.",
            "full": "Responde preguntas y prepara documentos de Excel, Word, PDF y PowerPoint con los datos y los textos que le envíes en el chat.",
        },
        "icons": {"color": "color.png", "outline": "outline.png"},
        "accentColor": "#2F6FED",
        "bots": [{
            "botId": settings.app_id, "scopes": ["personal"], "supportsFiles": True, "isNotificationOnly": False,
            "commandLists": [{"scopes": ["personal"], "commands": [{"title": "nuevo", "description": "Olvida la conversación y empieza de cero"}]}],
        }],
        "validDomains": [],
    }  # fmt: skip
    if settings.search:
        app["webApplicationInfo"] = {"id": settings.app_id, "resource": settings.resource}
    if today >= FILES_PERMISSION_FROM:
        app["webApplicationInfo"] = {"id": settings.app_id, **app.get("webApplicationInfo", {})}
        app["authorization"] = {"permissions": {"resourceSpecific": [{"name": "File.ReadSelected.User", "type": "Application"}]}}
    return app


def write_package(app: dict, out: Path) -> Path:
    icons = resources.files("devfactory.teams").joinpath("icons")
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", json.dumps(app, indent=2, ensure_ascii=False))
        for icon in ("color.png", "outline.png"):
            archive.writestr(icon, icons.joinpath(icon).read_bytes())
    return out

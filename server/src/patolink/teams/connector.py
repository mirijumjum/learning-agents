"""Microsoft's side: the Bot Connector, which brings the messages of Teams and takes the answers.

It identifies itself with a signed token, and this server with a certificate. A password would do for the messages, but
not for reading the files people send: SharePoint only takes a certificate.
"""

from __future__ import annotations

import asyncio
import base64
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, urlsplit

import httpx
import jwt
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization

from patolink.config import ConfigError, TeamsSettings, is_secure_url
from patolink.errors import AssistError
from patolink.signin import SignInUnavailable, get_json

ISSUER = "https://api.botframework.com"
SCOPE = "https://api.botframework.com/.default"
CHANNEL = "msteams"
CLOCK_SKEW_SECONDS = 300  # the one Microsoft asks for
KEYS_LAST_SECONDS = 24 * 3600
KEYS_RETRY_SECONDS = 60
ATTEMPTS = 3
BUSY = (412, 429, 500, 502, 503, 504)
MAX_WAIT = 30
FILE_INFO = "application/vnd.microsoft.teams.file.download.info"


class NotFromTeams(Exception):
    """The request does not come from Microsoft, or is not for this bot."""


class TeamsUnavailable(Exception):
    """Microsoft's services did not do what they were asked."""


@dataclass(frozen=True)
class Certificate:
    key: object
    thumbprint: str

    @classmethod
    def read(cls, path: str) -> Certificate:
        try:
            data = Path(path).read_bytes()
            key = serialization.load_pem_private_key(data, password=None)
            certificate = x509.load_pem_x509_certificate(data)
        except (OSError, ValueError, TypeError) as exc:
            raise ConfigError(f"PATOLINK_TEAMS_CERTIFICATE: {path} has to be a PEM file with a key without password and its certificate.") from exc
        if certificate.public_key() != key.public_key():
            raise ConfigError(f"PATOLINK_TEAMS_CERTIFICATE: the key of {path} is not the one of its certificate.")
        return cls(key, base64.urlsafe_b64encode(certificate.fingerprint(hashes.SHA256())).decode("ascii"))


class IncomingTokens:
    """Checks the token each message of Teams comes with."""

    def __init__(self, settings: TeamsSettings) -> None:
        self._settings = settings
        self._keys: dict[str, dict] = {}
        self._read_at = float("-inf")
        self._lock = asyncio.Lock()

    async def claims(self, token: str) -> dict:
        try:
            key_id = str(jwt.get_unverified_header(token).get("kid", ""))
            key = await self._key(key_id)
            if CHANNEL not in (key.get("endorsements") or []):
                raise NotFromTeams("the key is not one of Teams")
            return jwt.decode(
                token, jwt.PyJWK.from_dict(key, algorithm="RS256").key, algorithms=["RS256"], audience=self._settings.app_id, issuer=ISSUER,
                leeway=CLOCK_SKEW_SECONDS, options={"require": ["exp", "iss", "aud"]},
            )  # fmt: skip
        except jwt.PyJWTError as exc:
            raise NotFromTeams(str(exc)) from exc

    async def _key(self, key_id: str) -> dict:
        async with self._lock:
            age = time.monotonic() - self._read_at
            if age > KEYS_LAST_SECONDS or (key_id not in self._keys and age > KEYS_RETRY_SECONDS):
                metadata = await get_json(self._settings.metadata_url)
                address = str(metadata.get("jwks_uri", ""))
                if not is_secure_url(address):
                    raise SignInUnavailable("The Bot Connector publishes no valid keys.")
                document = await get_json(address)
                self._keys = {str(key.get("kid")): key for key in document.get("keys", []) if isinstance(key, dict)}
                self._read_at = time.monotonic()
        if key_id not in self._keys:
            raise NotFromTeams("unknown key")
        return self._keys[key_id]


def check_service(claims: dict, activity: dict) -> None:
    """The address to answer to is the one Microsoft signed: otherwise the answer could be sent to anybody."""
    signed = str(claims.get("serviceurl") or claims.get("serviceUrl") or "").rstrip("/")
    address = str(activity.get("serviceUrl") or "")
    if not signed or address.rstrip("/") != signed or not is_secure_url(address):
        raise NotFromTeams("the address to answer to is not the signed one")
    if activity.get("channelId") != CHANNEL:
        raise NotFromTeams("it is not from Teams")


class Connector:
    """What this server asks Microsoft for."""

    def __init__(self, settings: TeamsSettings, wait: Callable[[float], Awaitable[None]] = asyncio.sleep) -> None:
        self._settings = settings
        self._certificate = Certificate.read(settings.certificate)
        self._tokens: dict[str, tuple[str, float]] = {}
        self._lock = asyncio.Lock()
        self._wait = wait

    async def token(self, scope: str = SCOPE) -> str:
        async with self._lock:
            token, until = self._tokens.get(scope, ("", 0.0))
            if time.monotonic() < until:
                return token
            token, seconds = await self._new_token(grant_type="client_credentials", scope=scope)
            self._tokens[scope] = (token, time.monotonic() + max(0, seconds - 300))
            return token

    async def on_behalf_of(self, person: str, scope: str) -> tuple[str, int]:
        """A token to act as a person, from the one Teams gave of them, and the seconds it lasts."""
        return await self._new_token(grant_type="urn:ietf:params:oauth:grant-type:jwt-bearer", assertion=person, requested_token_use="on_behalf_of", scope=scope)

    async def _new_token(self, **form: str) -> tuple[str, int]:
        address = f"{self._settings.login_url}/{self._settings.tenant_id}/oauth2/v2.0/token"
        form |= {
            "client_id": self._settings.app_id,
            "client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", "client_assertion": self._assertion(address),
        }  # fmt: skip
        try:
            async with httpx.AsyncClient(timeout=30) as client:
                response = await client.post(address, data=form)
            answer = response.json()
            if response.status_code != 200:
                # Like "AADSTS700027: ...": the rest of the message has identifiers nobody needs.
                raise TeamsUnavailable(f"Microsoft gave no token: {str(answer.get('error_description') or answer.get('error'))[:200].splitlines()[0]}")
            return str(answer["access_token"]), int(answer.get("expires_in", 3600))
        except (httpx.HTTPError, ValueError, KeyError, AttributeError) as exc:
            raise TeamsUnavailable(f"Microsoft's sign-in cannot be used ({type(exc).__name__}).") from exc

    def _assertion(self, audience: str) -> str:
        now, app = int(time.time()), self._settings.app_id
        claims = {"aud": audience, "iss": app, "sub": app, "jti": str(uuid.uuid4()), "nbf": now - 60, "exp": now + 600}
        return jwt.encode(claims, self._certificate.key, algorithm="PS256", headers={"x5t#S256": self._certificate.thumbprint})

    async def _call(self, method: str, activity: dict, path: str, body: dict | None = None) -> dict:
        address = f"{activity['serviceUrl'].rstrip('/')}/v3/conversations/{quote(activity['conversation']['id'], safe='')}/{path}"
        for attempt in range(1, ATTEMPTS + 1):
            headers = {"Authorization": f"Bearer {await self.token()}"}
            pause = 2.0**attempt
            try:
                async with httpx.AsyncClient(timeout=30) as client:
                    response = await client.request(method, address, json=body, headers=headers)
                if response.is_success:
                    document = response.json() if response.content else {}
                    return document if isinstance(document, dict) else {}
                problem = f"HTTP {response.status_code}"
                if response.status_code not in BUSY:
                    raise TeamsUnavailable(f"Teams answered {problem}.")
                if (asked := response.headers.get("Retry-After", "")).isdigit():
                    pause = float(asked)
            except httpx.TimeoutException as exc:
                # It may have arrived: sending it again could show it twice.
                raise TeamsUnavailable("Teams did not answer.") from exc
            except (httpx.HTTPError, ValueError) as exc:
                problem = type(exc).__name__
            if attempt < ATTEMPTS:
                await self._wait(min(pause, MAX_WAIT))
        raise TeamsUnavailable(f"Teams cannot be reached ({problem}).")

    async def send(self, activity: dict, **fields: object) -> None:
        """Something to the conversation `activity` comes from."""
        await self._call("POST", activity, "activities", {
            "type": "message", "from": activity["recipient"], "recipient": activity["from"], "conversation": activity["conversation"], **fields,
        })  # fmt: skip

    async def member(self, activity: dict) -> dict:
        """The profile of who wrote: the message itself only has an identifier."""
        return await self._call("GET", activity, f"members/{quote(activity['from']['id'], safe='')}")

    async def file(self, address: str, limit: int) -> bytes:
        """A file somebody put in the chat. The token only goes to SharePoint, where Teams keeps them."""
        parts = urlsplit(address)
        if not is_secure_url(address) or not (parts.hostname or "").lower().endswith(self._settings.file_hosts):
            raise AssistError("The file is not where Teams keeps them.")
        headers = {"Authorization": f"Bearer {await self.token(f'{parts.scheme}://{parts.netloc}/.default')}"}
        async with httpx.AsyncClient(timeout=60) as client:
            return await read_file(client, address, limit, headers)


async def read_file(client: httpx.AsyncClient, address: str, limit: int, headers: dict[str, str] | None = None) -> bytes:
    """A file of SharePoint, that is not read beyond `limit`."""
    data = bytearray()
    try:
        async with client.stream("GET", address, headers=headers) as response:
            if response.status_code != 200:
                raise TeamsUnavailable(f"SharePoint did not give the file (HTTP {response.status_code}).")
            async for piece in response.aiter_bytes():
                data += piece
                if len(data) > limit:
                    raise AssistError(f"The file is larger than {limit // 1_000_000} MB.")
    except httpx.HTTPError as exc:
        raise TeamsUnavailable(f"SharePoint cannot be reached ({type(exc).__name__}).") from exc
    return bytes(data)

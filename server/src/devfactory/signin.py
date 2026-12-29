"""The developers' sign-in with their company account, by OpenID Connect (Microsoft Entra ID, Okta, Keycloak...).

The IDE signs the developer in on the company's own page and sends the ID token it gets as the bearer token of
every request. The server checks the token's signature, issuer, audience, dates and e-mail domain, and stores
nothing: neither passwords nor tokens. It is unrelated to the model's credentials, which only the server has.
"""

from __future__ import annotations

import asyncio
import time

import httpx
import jwt

from devfactory.config import SignInSettings, is_secure_url

# Public-key signatures only: with a symmetric one, whoever knows the public key could sign.
ALGORITHMS = ("RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512")
EMAIL_CLAIMS = ("email", "preferred_username", "upn")
CLOCK_SKEW_SECONDS = 60
KEYS_RETRY_SECONDS = 60


class SignInRejected(Exception):
    """The token is not valid here. The message is for the developer."""


class SignInUnavailable(Exception):
    """The company's identity service cannot be used now."""


class CompanySignIn:
    def __init__(self, settings: SignInSettings) -> None:
        self._settings = settings
        self._provider: dict | None = None
        self._keys: dict[str, jwt.PyJWK] = {}
        self._keys_read_at = float("-inf")
        self._lock = asyncio.Lock()

    async def client_info(self) -> dict[str, str]:
        """What an IDE needs to start the sign-in. Nothing here is secret."""
        provider = await self._discover()
        return {
            "issuer": provider["issuer"],
            "authorize_url": provider["authorization_endpoint"],
            "token_url": provider["token_endpoint"],
            "client_id": self._settings.client_id,
            "scopes": self._settings.scopes,
            "redirect_uri": self._settings.redirect_uri,
            # To sign in with a code, when the browser cannot come back to the IDE (it runs in another machine).
            **({"device_url": device} if is_secure_url(device := str(provider.get("device_authorization_endpoint") or "")) else {}),
        }

    async def email(self, token: str) -> str:
        """The e-mail of the developer the token belongs to."""
        try:
            header = jwt.get_unverified_header(token)
            if header.get("alg") not in ALGORITHMS:
                raise SignInRejected("Your sign-in is not valid: sign in again.")
            provider = await self._discover()
            key = await self._key(header.get("kid", ""))
            claims = jwt.decode(
                token,
                key.key,
                algorithms=[header["alg"]],
                audience=self._settings.client_id,
                issuer=provider["issuer"],
                leeway=CLOCK_SKEW_SECONDS,
                options={"require": ["exp", "iss", "aud"]},
            )
        except jwt.ExpiredSignatureError as exc:
            raise SignInRejected("Your sign-in expired: sign in again.") from exc
        except jwt.PyJWTError as exc:
            raise SignInRejected("Your sign-in is not valid: sign in again.") from exc
        return self._company_email(claims)

    def _company_email(self, claims: dict) -> str:
        values = (str(claims.get(name) or "").strip().lower() for name in EMAIL_CLAIMS)
        email = next((value for value in values if "@" in value), "")
        if not email:
            raise SignInRejected("Your account has no e-mail address: ask for one, then sign in again.")
        if claims.get("email_verified") in (False, "false"):
            raise SignInRejected(f"The address {email} is not verified.")
        if email.rpartition("@")[2] not in self._settings.email_domains:
            raise SignInRejected(f"{email} is not a company account: sign in with your work e-mail.")
        return email

    async def _discover(self) -> dict:
        """The provider's published addresses, read once."""
        async with self._lock:
            if self._provider is None:
                provider = await _get_json(f"{self._settings.issuer}/.well-known/openid-configuration")
                if str(provider.get("issuer", "")).rstrip("/") != self._settings.issuer:
                    raise SignInUnavailable("The sign-in service names another issuer: check DEVFACTORY_SIGNIN_ISSUER.")
                for name in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
                    if not is_secure_url(str(provider.get(name, ""))):
                        raise SignInUnavailable(f"The sign-in service publishes no valid {name}.")
                self._provider = provider
            return self._provider

    async def _key(self, key_id: str) -> jwt.PyJWK:
        """The public key that signed a token. Unknown ones are looked up again: providers rotate them."""
        provider = await self._discover()
        async with self._lock:
            if key_id not in self._keys and time.monotonic() - self._keys_read_at > KEYS_RETRY_SECONDS:
                document = await _get_json(provider["jwks_uri"])
                try:
                    key_set = jwt.PyJWKSet.from_dict(document)
                except jwt.PyJWTError as exc:
                    raise SignInUnavailable("The sign-in service publishes no usable keys.") from exc
                self._keys = {key.key_id or "": key for key in key_set.keys}
                self._keys_read_at = time.monotonic()
            if key_id not in self._keys:
                raise SignInRejected("Your sign-in is not valid: sign in again.")
            return self._keys[key_id]


async def _get_json(url: str) -> dict:
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.get(url)
        response.raise_for_status()
        document = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise SignInUnavailable(f"The company sign-in service cannot be used ({type(exc).__name__}).") from exc
    if not isinstance(document, dict):
        raise SignInUnavailable("The company sign-in service sent something unexpected.")
    return document

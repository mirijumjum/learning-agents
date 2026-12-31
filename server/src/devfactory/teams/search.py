"""The documents of the company, in SharePoint and OneDrive, as the person who asks sees them.

Microsoft Graph searches with a token of that person, never with one of the server: nobody finds what they could not
already open. The token comes from Teams, without asking for anything, once an administrator has allowed it.
"""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from dataclasses import dataclass, field
from urllib.parse import quote, urlsplit

import httpx
import jwt

from devfactory.config import TeamsSettings, is_secure_url
from devfactory.files import AssistError
from devfactory.teams.connector import Connector, TeamsUnavailable
from devfactory.teams.memory import Shelf

SCOPE = "Files.Read.All"
OAUTH_CARD = "application/vnd.microsoft.card.oauth"
CONNECTION = "devfactory-search"
WAIT_SECONDS = 60  # for Teams to bring the token
TOKEN_SECONDS = 3_000
MAX_HITS = 10
MAX_WORDS = 20
KINDS = ("docx", "pdf", "xlsx", "csv", "txt", "md")


class NotAllowed(Exception):
    """Teams gave no token of this person."""


@dataclass(frozen=True)
class Found:
    name: str
    address: str
    drive: str
    item: str


@dataclass
class _Waiting:
    who: str
    token: asyncio.Future = field(default_factory=lambda: asyncio.get_running_loop().create_future())


class PeopleTokens:
    """The token of each person for Graph. Only in memory."""

    def __init__(self, settings: TeamsSettings, connector: Connector, wait_seconds: float = WAIT_SECONDS) -> None:
        self._settings, self._connector, self._wait_seconds = settings, connector, wait_seconds
        self._tokens: Shelf[tuple[str, float]] = Shelf(TOKEN_SECONDS, lambda item: len(item[0]), renew=False)
        self._waiting: dict[str, _Waiting] = {}

    async def of(self, activity: dict) -> str:
        """The one kept, or a new one: a card asks Teams for it, and the answer arrives as another message (`take`)."""
        who = _identity(activity)
        if not who:
            raise NotAllowed
        token, until = self._tokens.get(who) or ("", 0.0)
        if time.monotonic() < until:
            return token
        key, waiting = str(uuid.uuid4()), _Waiting(who)
        self._waiting[key] = waiting
        try:
            card = {"text": "SharePoint", "connectionName": CONNECTION, "tokenExchangeResource": {"id": key, "uri": self._settings.resource}, "buttons": []}
            await self._connector.send(activity, attachments=[{"contentType": OAUTH_CARD, "content": card}])
            return await asyncio.wait_for(waiting.token, self._wait_seconds)
        except asyncio.TimeoutError as exc:
            raise NotAllowed from exc
        finally:
            del self._waiting[key]

    async def take(self, activity: dict) -> bool:
        """The token Teams brings. Every device of the person may bring one: the first is enough."""
        value = activity.get("value") if isinstance(activity.get("value"), dict) else {}
        waiting, theirs = self._waiting.get(str(value.get("id"))), value.get("token")
        if waiting is None:
            return bool(self._tokens.get(_identity(activity)))
        if waiting.who != _identity(activity) or not isinstance(theirs, str):
            return False
        token, seconds = await self._connector.on_behalf_of(theirs, f"{self._settings.graph_url}/{SCOPE}")
        # Microsoft has just accepted this token, so what it says is true: it has to be of who wrote the message.
        try:
            claims = jwt.decode(theirs, options={"verify_signature": False})
        except jwt.PyJWTError:
            return False
        if f"{claims.get('tid')}/{claims.get('oid')}".lower() != waiting.who:
            return False
        self._tokens.put(waiting.who, (token, time.monotonic() + max(0, seconds - 300)))
        if not waiting.token.done():
            waiting.token.set_result(token)
        return True

    def refuse(self, activity: dict) -> None:
        """Teams says that it cannot get one."""
        for waiting in self._waiting.values():
            if waiting.who == _identity(activity) and not waiting.token.done():
                waiting.token.set_exception(NotAllowed())

    def forget(self, activity: dict) -> None:
        self._tokens.drop(_identity(activity))


def _identity(activity: dict) -> str:
    data = activity.get("channelData")
    tenant = data.get("tenant") if isinstance(data, dict) else None
    person, company = activity["from"].get("aadObjectId"), tenant.get("id") if isinstance(tenant, dict) else None
    return f"{company}/{person}".lower() if person and company else ""


def query_of(words: str) -> str:
    """Only words: the signs and the capital letters of the search language would change what is asked for."""
    plain = " ".join(re.findall(r"\w+", words.lower())[:MAX_WORDS])
    return f"{plain} ({' OR '.join(f'filetype:{kind}' for kind in KINDS)})" if plain else ""


async def search(settings: TeamsSettings, token: str, words: str) -> list[Found]:
    query = query_of(words)
    if not query:
        return []
    body = {"requests": [{"entityTypes": ["driveItem"], "query": {"queryString": query}, "from": 0, "size": MAX_HITS}]}
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(f"{settings.graph_url}/v1.0/search/query", json=body, headers={"Authorization": f"Bearer {token}"})
        if response.status_code in (401, 403):
            raise NotAllowed
        if response.status_code != 200:
            raise TeamsUnavailable(f"Microsoft Graph did not search (HTTP {response.status_code}).")
        containers = [c for answer in response.json()["value"] for c in answer.get("hitsContainers") or []]
        items = [hit["resource"] for container in containers for hit in container.get("hits") or []]
        return [Found(str(i["name"]), str(i.get("webUrl") or ""), str(i["parentReference"]["driveId"]), str(i["id"])) for i in items if _is_whole(i)]
    except httpx.HTTPError as exc:
        raise TeamsUnavailable(f"Microsoft Graph cannot be reached ({type(exc).__name__}).") from exc
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise TeamsUnavailable("Microsoft Graph answered something that is not understood.") from exc


def _is_whole(item: object) -> bool:
    return isinstance(item, dict) and all(item.get(name) for name in ("id", "name")) and bool((item.get("parentReference") or {}).get("driveId"))


async def download(settings: TeamsSettings, token: str, found: Found, limit: int) -> bytes:
    """Graph answers with the address where the file is for a moment. That one needs no token, and does not get it."""
    address = f"{settings.graph_url}/v1.0/drives/{quote(found.drive, safe='')}/items/{quote(found.item, safe='')}/content"
    data = bytearray()
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.get(address, headers={"Authorization": f"Bearer {token}"})
            place = response.headers.get("Location", "")
            if response.status_code != 302 or not is_secure_url(place) or not (urlsplit(place).hostname or "").lower().endswith(settings.file_hosts):
                raise TeamsUnavailable(f"Microsoft Graph did not give a file (HTTP {response.status_code}).")
            async with client.stream("GET", place) as content:
                if content.status_code != 200:
                    raise TeamsUnavailable(f"SharePoint did not give a file (HTTP {content.status_code}).")
                async for piece in content.aiter_bytes():
                    data += piece
                    if len(data) > limit:
                        raise AssistError(f"The file is larger than {limit // 1_000_000} MB.")
    except httpx.HTTPError as exc:
        raise TeamsUnavailable(f"SharePoint cannot be reached ({type(exc).__name__}).") from exc
    return bytes(data)

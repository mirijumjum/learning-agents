"""What the bot does with a message: answers it, reads the files it brings, or makes a document.

Teams only waits some seconds for each message, and a model may take minutes: it is told at once that the message
arrived, and the answer is sent when it is ready.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from collections import OrderedDict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import partial
from urllib.parse import quote

from aiohttp import web

from devfactory.auth import Caller, json_error
from devfactory.config import Settings
from devfactory.documents.reading import MAX_FILES, Files, parse_files
from devfactory.errors import describe_failure
from devfactory.files import AssistError
from devfactory.signin import SignInUnavailable
from devfactory.teams import search
from devfactory.teams.activity import is_personal, read_activity, tenant_of
from devfactory.teams.answering import FILES, LINK_MINUTES, Answer, Refused, Services, as_item
from devfactory.teams.connector import FILE_INFO, Connector, IncomingTokens, NotFromTeams, TeamsUnavailable, check_service
from devfactory.teams.memory import Conversation, Downloads, Shelf
from devfactory.teams.texts import texts_for

log = logging.getLogger("devfactory")

MESSAGES = "/api/messages"
REMEMBER_HOURS = 2
MAX_MESSAGE = 15_000  # of characters: Teams rejects the very long ones
MAX_TEXT = 20_000
TYPING_SECONDS = 4
MAX_SEEN = 2_000
FORGET = re.compile(r"/?(nuevo|nueva conversaci[oó]n|empezar de nuevo|new|new conversation|start again)\W*", re.IGNORECASE)

class TeamsBot:
    """`assistant` is the one of the API (devfactory.api.assistant)."""

    def __init__(self, settings: Settings, assistant, connector: Connector | None = None) -> None:
        self.settings = settings.teams
        self.domains = settings.sign_in.email_domains
        self.assistant = assistant
        self.connector = connector or Connector(settings.teams)
        self.tokens = IncomingTokens(settings.teams)
        self.conversations: Shelf[Conversation] = Shelf(REMEMBER_HOURS * 3600, lambda c: c.size, renew=True)
        self.people: Shelf[str] = Shelf(3600, len, renew=False)
        self.downloads = Downloads(LINK_MINUTES)
        self.graph = search.PeopleTokens(settings.teams, self.connector)
        self.services = Services(settings.teams, assistant, self.graph, self.downloads)
        self._seen: OrderedDict[str, None] = OrderedDict()
        self._tasks: set[asyncio.Task] = set()

    def routes(self) -> list[web.RouteDef]:
        return [web.post(MESSAGES, self.receive), web.get(FILES + "{key}", self.download)]

    async def close(self, app: web.Application | None = None) -> None:
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    # --- What comes in
    async def receive(self, request: web.Request) -> web.Response:
        scheme, _, token = request.headers.get("Authorization", "").partition(" ")
        try:
            if scheme.lower() != "bearer" or not token:
                raise NotFromTeams("no token")
            claims = await self.tokens.claims(token.strip())  # before reading anything it sends
            activity = await read_activity(request)
            check_service(claims, activity)
        except NotFromTeams as exc:
            log.warning("teams: rejected a request: %s", exc)
            return json_error(403, "Only Microsoft Teams can use this address.")
        except SignInUnavailable as exc:
            log.warning("teams: cannot check a request: %s", exc)
            return json_error(502, "Microsoft's keys cannot be read now.")
        if activity["type"] == "invoke":
            return await self._invoked(activity)
        if self._is_new(activity):
            task = asyncio.create_task(self._attend(activity))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
        return web.json_response({})

    async def _invoked(self, activity: dict) -> web.Response:
        """Teams waits for the answer to these: they bring the token of a person, or say that there is none."""
        if not self.settings.search or not is_personal(activity) or tenant_of(activity).lower() != self.settings.tenant_id.lower():
            return web.json_response({}, status=501)
        if activity.get("name") == "signin/tokenExchange":
            try:
                if await self.graph.take(activity):
                    return web.json_response({})
            except TeamsUnavailable as exc:
                log.warning("teams: a token could not be exchanged: %s", exc)
            self.graph.refuse(activity)
            return web.json_response({}, status=412)
        if activity.get("name") == "signin/failure":
            self.graph.refuse(activity)
            return web.json_response({})
        return web.json_response({}, status=501)

    def _is_new(self, activity: dict) -> bool:
        """Teams sends a message again if it thinks that it did not arrive."""
        key = f"{activity['conversation']['id']} {activity.get('id')}"
        if activity.get("id") and key in self._seen:
            return False
        self._seen[key] = None
        while len(self._seen) > MAX_SEEN:
            self._seen.popitem(last=False)
        return True

    async def download(self, request: web.Request) -> web.Response:
        file = self.downloads.get(request.match_info["key"])
        if file is None:
            return web.Response(status=404, text="This link no longer works: ask for the document again.\nEste enlace ya no funciona: pide otra vez el documento.")
        headers = {
            "Content-Disposition": f"attachment; filename=\"{file.name}\"; filename*=UTF-8''{quote(file.name)}",
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        }  # fmt: skip
        return web.Response(body=file.content, content_type=file.media_type, headers=headers)

    # --- What is done with it
    async def _attend(self, activity: dict) -> None:
        texts = texts_for(activity)

        async def say(what: str, /, **values: object) -> None:
            await self._write(activity, texts[what].format(**values))

        try:
            if activity["type"] == "conversationUpdate":
                added = activity.get("membersAdded") or []
                if any(isinstance(m, dict) and m.get("id") == activity["recipient"]["id"] for m in added) and is_personal(activity):
                    await say("hello", hours=REMEMBER_HOURS)
                return
            if activity["type"] != "message":
                return
            if not is_personal(activity):
                await say("personal")
                return
            person = await self._person(activity)
            if person is None:
                await say("stranger")
                return
            await self._message(activity, Caller(person, is_service=False), say)
        except TeamsUnavailable as exc:
            log.error("teams: %s", exc)
            with contextlib.suppress(TeamsUnavailable):
                await say("unavailable")
        except Refused as exc:
            await self._last_words(say, "failed", why=exc)
        except Exception as exc:
            status, message = describe_failure(exc)
            if status >= 500:
                log.error("teams: a message failed", exc_info=exc)
            await self._last_words(say, "failed", why=message)

    @staticmethod
    async def _last_words(say, what: str, /, **values: object) -> None:
        try:
            await say(what, **values)
        except TeamsUnavailable as exc:
            log.error("teams: %s", exc)

    async def _person(self, activity: dict) -> str | None:
        """The e-mail of who writes, if they are of the company: the same name they have in the IDE."""
        if tenant_of(activity).lower() != self.settings.tenant_id.lower():
            return None
        key = activity["from"]["id"]
        if (known := self.people.get(key)) is not None:
            return known
        member = await self.connector.member(activity)
        values = (str(member.get(name) or "").strip().lower() for name in ("email", "userPrincipalName"))
        email = next((value for value in values if "@" in value), "")
        if email.rpartition("@")[2] not in self.domains:
            return None
        self.people.put(key, email)
        return email

    async def _message(self, activity: dict, caller: Caller, say) -> None:
        key = activity["conversation"]["id"]
        conversation = self.conversations.get(key)
        if conversation is None:
            conversation = Conversation()
            self.conversations.put(key, conversation)
        text = str(activity.get("text") or "").strip()
        async with conversation.lock:
            if FORGET.fullmatch(text):
                conversation.clear()
                await say("forgotten")
                return
            if len(text) > MAX_TEXT:
                raise AssistError(f"The message is longer than {MAX_TEXT} characters: send the data in a file.")
            async with self._typing(activity):
                complete = await self._read_files(activity, conversation, say)
                if not text:
                    return
                if complete:  # with a file missing, the answer would be about something else
                    await Answer(self.services, activity, caller, conversation, text, partial(self._write, activity), say).send()

    async def _read_files(self, activity: dict, conversation: Conversation, say) -> bool:
        """Keeps the files of the message with the conversation. False if one could not be read."""
        attachments = [a for a in activity.get("attachments") or [] if isinstance(a, dict)]
        sent = [a for a in attachments if a.get("contentType") == FILE_INFO]
        if any(str(a.get("contentType", "")).startswith("image/") for a in attachments):
            await say("other")
        got = Files()
        for attachment in sent:
            name = str(attachment.get("name") or "file")
            info = attachment.get("content") if isinstance(attachment.get("content"), dict) else {}
            try:
                data = await self.connector.file(str(info.get("downloadUrl") or ""), self.assistant.settings.max_request_bytes)
                item = as_item(name, data)
                kept = {n: i for n, i in conversation.data.items() if n.lower() != name.lower()}
                kept = dict(list(kept.items())[-(MAX_FILES - 1):])  # the oldest leaves its place
                read = await asyncio.to_thread(parse_files, {"data": [item]})
                await asyncio.to_thread(parse_files, {"data": [*kept.values(), item]})  # all of them together also fit
                conversation.data = {**kept, name: item}
                got.tables += read.tables
                got.texts += read.texts
            except (AssistError, TeamsUnavailable) as exc:
                log.info("teams: a file could not be read: %s", type(exc).__name__)
                await say("unread", name=name, why=exc)
                return False
        if got.names and not str(activity.get("text") or "").strip():
            texts = texts_for(activity)
            files = [texts["table"].format(name=t.name, rows=len(t.rows), columns=", ".join(t.columns[:12])) for t in got.tables]
            files += [texts["text"].format(name=t.name, words=len(t.content.split())) for t in got.texts]
            await say("got", files=", ".join(files))
        return True

    # --- What goes out
    async def _write(self, activity: dict, text: str) -> None:
        for start in range(0, len(text), MAX_MESSAGE):
            await self.connector.send(activity, text=text[start : start + MAX_MESSAGE], textFormat="markdown")

    @asynccontextmanager
    async def _typing(self, activity: dict) -> AsyncIterator[None]:
        """The dots that say somebody is writing: Teams takes them away after some seconds."""

        async def dots() -> None:
            with contextlib.suppress(TeamsUnavailable):  # the answer will say it, if it goes on
                while True:
                    await self.connector.send(activity, type="typing")
                    await asyncio.sleep(TYPING_SECONDS)

        task = asyncio.create_task(dots())
        try:
            yield
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

"""One message of a person, answered: with words, after searching the documents of the company, or with a document."""

from __future__ import annotations

import asyncio
import base64
import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Protocol
from urllib.parse import quote

from devfactory import documents
from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent
from devfactory.assist import clean_text
from devfactory.auth import Caller
from devfactory.config import Settings, TeamsSettings
from devfactory.documents.reading import MAX_FILES, Files, parse_files
from devfactory.files import AssistError
from devfactory.teams import search
from devfactory.teams.connector import TeamsUnavailable
from devfactory.teams.memory import Conversation, Downloads, ReadyFile
from devfactory.teams.texts import texts_for

log = logging.getLogger("devfactory")

FILES = "/teams/files/"
LINK_MINUTES = 60
MAX_TURNS = 12
MAX_TURN_CHARS = 4_000
MAKE_DOCUMENT = re.compile(r"\W*DOCUMENT\W*(\n|\Z)")
SEARCH = re.compile(r"\W*SEARCH:(.+)")
MAX_READ = 4  # documents found, for one answer
IMAGE_OR_LINK = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
CAN_SEARCH = (
    "YOU CAN SEARCH the documents of the company (SharePoint and OneDrive) that this person can open. If the answer is probably there, and not in what "
    "you have, answer only one line: SEARCH: and the few words that such a document would have.\n\n"
)


class Refused(Exception):
    """This person cannot use the models now. The message is for them."""


class Say(Protocol):
    """Says one of the texts of the bot."""

    def __call__(self, what: str, /, **values: object) -> Awaitable[None]: ...


def chat_prompt(conversation: Conversation, files: Files, text: str, room: int) -> str:
    # "And in the second one?": what they asked before says what they are talking about.
    before = " ".join(what for who, what in conversation.turns[-2:] if who == "THEY")
    data = documents.describe_files(files, f"{text} {before}", room) or "(none)"
    room = room // 2 if files.texts else room
    return f"DATA THEY SENT:\n{data}\n\n{_earlier(conversation, room)}THEIR MESSAGE:\n{text}"


def _earlier(conversation: Conversation, room: int) -> str:
    """The latest of what was said, as much as there is room for."""
    lines: list[str] = []
    for who, what in reversed(conversation.turns):
        line = f"{who}: {what[:MAX_TURN_CHARS]}"
        room -= len(line)
        if room < 0:
            break
        lines.insert(0, line)
    return "EARLIER IN THE CONVERSATION:\n" + "\n".join(lines) + "\n\n" if lines else ""


@dataclass
class Services:
    """What the bot has to answer with. `assistant` is the one of the API: the turns, the limits and the usage are the same."""

    settings: TeamsSettings
    assistant: object
    graph: search.PeopleTokens
    downloads: Downloads


@dataclass
class Answer:
    """The answer to one message. `write` sends any text; `say`, one of those of the bot."""

    services: Services
    activity: dict
    caller: Caller
    conversation: Conversation
    text: str
    write: Callable[[str], Awaitable[None]]
    say: Say
    found: list[tuple[search.Found, dict]] = field(default_factory=list)  # in the documents of the company, read as the files they send
    words: str = ""  # what was searched

    async def send(self) -> None:
        answer = await self._ask()
        if self.services.settings.search and (asked := SEARCH.match(answer)):
            self.words = " ".join(asked.group(1).split())[:200]
            answer = await self._ask_with_documents()
            if answer is None:
                return
        if MAKE_DOCUMENT.match(answer):
            await self._make_document()
            return
        answer = answer or "…"
        await self.write(answer)
        self._remember(answer)

    def _remember(self, answered: str) -> None:
        self.conversation.turns = [*self.conversation.turns, ("THEY", self.text), ("YOU", answered)][-MAX_TURNS:]

    async def _ask(self) -> str:
        return await self.services.assistant.run(self.caller, "teams", self._chat)

    async def _chat(self, settings: Settings, factory: ClientFactory, meter: Meter) -> str:
        files = await asyncio.to_thread(parse_files, {"data": list(self.conversation.data.values())})
        room = settings.guide_chars // 2 if self.found else settings.guide_chars
        prompt = await asyncio.to_thread(chat_prompt, self.conversation, files, self.text, room)
        if self.found:
            theirs = await asyncio.to_thread(parse_files, {"data": [item for _, item in self.found]})
            described = await asyncio.to_thread(documents.describe_files, theirs, f"{self.text} {self.words}", settings.guide_chars)
            prompt = f"FOUND IN THE DOCUMENTS OF THE COMPANY:\n{described}\n\n{prompt}"
        elif self.services.settings.search:
            prompt = CAN_SEARCH + prompt
        return clean_text(await ask_agent(make_agent(settings, factory, "teams_chat"), prompt, meter))

    async def _ask_with_documents(self) -> str | None:
        """The answer with what the company's documents say. None if there is none, and then it has said why."""
        await self.say("searching", words=re.sub(r"[^\w\s]", " ", self.words))
        try:
            self.found = await self._search()
        except search.NotAllowed:
            await self.say("not_allowed")
            return None
        answer = await self._ask() if self.found else ""
        if not self.found or SEARCH.match(answer):
            await self.say("nothing")
            self._remember("(you searched the documents of the company and found nothing)")
            return None
        return answer if MAKE_DOCUMENT.match(answer) else self._with_sources(answer)

    def _with_sources(self, answer: str) -> str:
        # A document may try to make it write an address that takes something away: only the real ones have a link.
        answer = IMAGE_OR_LINK.sub(r"\1", answer)
        links = [_link(one) for one, _ in self.found if one.address.startswith("https://")]
        return "\n".join([answer, "", texts_for(self.activity)["sources"], *links]) if links else answer

    async def _search(self) -> list[tuple[search.Found, dict]]:
        """What the person can open about something, read as the files they send."""
        settings, graph = self.services.settings, self.services.graph
        try:
            token = await graph.of(self.activity)
            found = await search.search(settings, token, self.words)
        except search.NotAllowed:
            graph.forget(self.activity)
            raise
        read: list[tuple[search.Found, dict]] = []
        for one in found:
            name = one.name
            if any(item["name"].lower() == name.lower() for _, item in read):
                name = f"{len(read) + 1} - {name}"
            try:
                data = await search.download(settings, token, one, self.services.assistant.settings.max_request_bytes)
                item = as_item(name, data)
                await asyncio.to_thread(parse_files, {"data": [*(i for _, i in read), item]})
            except (AssistError, TeamsUnavailable) as exc:
                log.info("teams: a document found could not be read: %s", type(exc).__name__)
                continue
            read.append((one, item))
            if len(read) == MAX_READ:
                break
        return read

    async def _make_document(self) -> None:
        if not self.services.assistant.settings.documents:
            raise Refused("Making documents is switched off on this server.")
        await self.say("making")
        made = await self.services.assistant.run(self.caller, "office", self._make)
        if made.question:
            await self.write(made.question)
            self._remember(made.question)
            return
        key = self.services.downloads.add(ReadyFile(made.name, made.media_type, base64.b64decode(made.content_base64)))
        await self.say("ready", name=made.name, url=f"{self.services.settings.link_url}{FILES}{key}", minutes=LINK_MINUTES)
        if made.check:
            await self.say("check", figures=", ".join(made.check[:20]))
        self.conversation.document = made.written
        self._remember(f"(you made the document {made.name})")

    async def _make(self, settings: Settings, factory: ClientFactory, meter: Meter) -> documents.Made:
        data = list(self.conversation.data.values())
        theirs = {item["name"].lower() for item in data}
        data = [*data, *(item for _, item in self.found if item["name"].lower() not in theirs)][:MAX_FILES]
        body = {"request": f"{_earlier(self.conversation, settings.guide_chars)}{self.text}", "data": data, "previous": self.conversation.document}
        return await documents.make(settings, factory, body, meter)


def as_item(name: str, data: bytes) -> dict[str, str]:
    """A file as devfactory.documents takes them."""
    return {"name": name, "content_base64": base64.b64encode(data).decode("ascii")}


def _link(found: search.Found) -> str:
    name = re.sub(r"[^\w .()-]", "_", found.name)
    address = quote(found.address, safe=":/?&=%#")
    return f"- [{name}]({address})"

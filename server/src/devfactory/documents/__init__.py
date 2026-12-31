"""Documents on request: "an Excel with the sales by region", from the files that come with the request.

The model decides what the document says and answers with JSON (devfactory.documents.content). The program works out
the tables and makes the file: no code of the model is run. Nothing is stored: the file goes back in the response.
"""

from __future__ import annotations

import asyncio
import base64
import re
import unicodedata
from dataclasses import dataclass, field

from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent, parse_tier
from devfactory.assist import parse_text
from devfactory.config import Settings
from devfactory.documents import excel, pdf, slides, word
from devfactory.documents.content import FORMATS, Document, Question
from devfactory.documents.data import describe
from devfactory.documents.figures import figures_to_check
from devfactory.documents.parsing import parse_document
from devfactory.documents.reading import Files, parse_files
from devfactory.documents.style import brand_of
from devfactory.documents.text import describe_texts
from devfactory.files import AssistError, FileProtocolError, clean_answer

ATTEMPTS = 3
MAX_PREVIOUS = 60_000
MEDIA_TYPES = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pdf": "application/pdf",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}


@dataclass
class Made:
    """The document, or the question the model needs answered to make it."""

    question: str = ""
    name: str = ""
    media_type: str = ""
    content_base64: str = ""
    check: list[str] = field(default_factory=list)  # figures the model wrote that are not in what it was given
    written: str = ""  # what the model wrote: sent back as `previous`, the next request can change it
    tokens: int = 0


def describe_files(files: Files, question: str, room: int) -> str:
    """What the model sees of them. Of `room` characters, half are for the texts: the rest is for what is said."""
    texts = [describe_texts(files.texts, question, room // 2)] if files.texts else []
    return "\n\n".join([*(describe(table) for table in files.tables), *texts])


def document_prompt(request: str, wanted: str | None, files: Files, room: int, previous: str = "") -> str:
    data = describe_files(files, request, room) or "(none: only what the request says)"
    kind = wanted or 'choose it from the request: "xlsx", "pdf", "pptx" or "docx"'
    before = f"THE DOCUMENT YOU WROTE BEFORE (if they ask to change it, write it whole with the changes):\n{previous}\n\n" if previous else ""
    return f"DATA:\n{data}\n\n{before}FORMAT: {kind}\n\nREQUEST:\n{request}"


async def make(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> Made:
    request = parse_text(body, "request", limit=settings.max_context_chars)
    wanted = body.get("format")
    if wanted is not None and wanted not in FORMATS:
        raise AssistError(f"'format' must be one of: {', '.join(FORMATS)}")
    previous = parse_text(body, "previous", required=False, limit=MAX_PREVIOUS)
    tier = parse_tier(body)
    files = await asyncio.to_thread(parse_files, body)
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = make_agent(settings, factory, "assist_document", tier=tier)
    prompt = first = await asyncio.to_thread(document_prompt, request, wanted, files, settings.guide_chars, previous)
    for attempt in range(1, ATTEMPTS + 1):
        answer = await ask_agent(agent, prompt, meter)
        try:
            document = await asyncio.to_thread(parse_document, answer, wanted, files.tables)
            break
        except Question as question:
            return Made(question=str(question), tokens=meter.used)
        except FileProtocolError as exc:
            if attempt == ATTEMPTS:
                raise
            prompt = f"{first}\n\nYOUR PREVIOUS ANSWER could not be used: {exc}\nAnswer again with the whole JSON object."
    content = await asyncio.to_thread(render, document, settings)
    check = await asyncio.to_thread(figures_to_check, document, "\n".join([request, *(text.content for text in files.texts)]), files.tables)
    written = clean_answer(answer)
    return Made(
        name=file_name(document), media_type=MEDIA_TYPES[document.format], content_base64=base64.b64encode(content).decode("ascii"),
        check=check, written=written if len(written) <= MAX_PREVIOUS else "", tokens=meter.used,
    )  # fmt: skip


def render(document: Document, settings: Settings) -> bytes:
    brand = brand_of(settings)
    if document.format == "xlsx":
        return excel.render(document, brand)
    if document.format == "docx":
        return word.render(document, brand, settings.docx_template)
    return pdf.render(document, brand) if document.format == "pdf" else slides.render(document, brand, settings.pptx_template)


def check_look(settings: Settings) -> None:
    """The colors, the logo and the templates are tried when the server starts, not when somebody asks for a document."""
    brand_of(settings)
    if settings.pptx_template:
        slides.open_template(settings.pptx_template)
    if settings.docx_template:
        word.open_template(settings.docx_template)


def file_name(document: Document) -> str:
    """From its title, with letters any system takes."""
    plain = unicodedata.normalize("NFKD", document.title).encode("ascii", "ignore").decode("ascii")
    return (re.sub(r"[^A-Za-z0-9]+", "-", plain).strip("-")[:80].strip("-") or "document") + f".{document.format}"

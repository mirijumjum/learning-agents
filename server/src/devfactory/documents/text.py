"""The texts that come with a request: PDF, Word and plain text files, read here.

The model sees them whole if they fit. If not, it sees the beginning and the parts that have the words of the question,
and it is told that there is more.
"""

from __future__ import annotations

import io
import math
import re
import threading
import unicodedata
import zipfile
from collections import Counter
from contextlib import closing
from dataclasses import dataclass

import docx
import pypdfium2
from docx.table import Table as WordTable

from devfactory.documents.data import MAX_UNZIPPED, clean_text
from devfactory.files import AssistError

MAX_PAGES = 500
MAX_CHARS = 2_000_000
CHUNK = 1_200
BEGINNING = 0.25  # of the room, for the first part
MIN_WORD = 4
PDFIUM = threading.Lock()  # it only takes one caller at a time, in the whole program

_WORD = re.compile(r"\w+")


@dataclass
class Text:
    name: str
    content: str


def read_pdf(name: str, data: bytes) -> Text:
    try:
        with PDFIUM, closing(pypdfium2.PdfDocument(data)) as document:
            if len(document) > MAX_PAGES:
                raise AssistError(f"{name!r} has more than {MAX_PAGES} pages.")
            pages, size = [], 0
            for number in range(len(document)):
                with closing(document[number]) as page, closing(page.get_textpage()) as words:
                    text = clean_text(words.get_text_bounded().replace("\r\n", "\n")).strip()
                size += len(text)
                _check_size(name, size)
                if text:
                    pages.append(f"[page {number + 1}]\n{text}")
    except pypdfium2.PdfiumError as exc:
        why = "it has a password." if "password" in str(exc).lower() else "it may be damaged."
        raise AssistError(f"{name!r} cannot be read as a PDF: {why}") from exc
    if not pages:
        raise AssistError(f"{name!r} has no text: its pages may be scanned images.")
    return Text(name, "\n\n".join(pages))


def read_word(name: str, data: bytes) -> Text:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if sum(entry.file_size for entry in archive.infolist()) > MAX_UNZIPPED:
                raise AssistError(f"{name!r} is too large.")
        lines = _blocks(docx.Document(io.BytesIO(data)))
    except AssistError:
        raise
    except Exception as exc:  # python-docx raises almost anything with a damaged file
        raise AssistError(f"{name!r} cannot be read as a Word file.") from exc
    return plain(name, "\n".join(lines))


def _blocks(document) -> list[str]:
    lines: list[str] = []
    for block in document.iter_inner_content():
        if isinstance(block, WordTable):
            for row in block.rows:
                cells = [" ".join(cell.text.split()) for cell in row.cells]
                lines.append(" | ".join(cell for i, cell in enumerate(cells) if i == 0 or cell != cells[i - 1]))  # joined cells come repeated
            continue
        if not block.text.strip():
            continue
        style = (block.style.name if block.style is not None else "") or ""
        level = re.fullmatch(r"Heading (\d)", style)
        mark = "# " if style == "Title" else "#" * int(level.group(1)) + " " if level else "- " if style.startswith("List") else ""
        lines.append(mark + block.text.strip())
    return lines


def plain(name: str, content: str) -> Text:
    content = clean_text(content.lstrip("\ufeff")).strip()
    _check_size(name, len(content))
    if not content:
        raise AssistError(f"{name!r} has no text.")
    return Text(name, content)


def _check_size(name: str, size: int) -> None:
    if size > MAX_CHARS:
        raise AssistError(f"{name!r} has more than {MAX_CHARS:,} characters.")


# --- What the model sees --------------------------------------------------------
def describe_texts(texts: list[Text], question: str, room: int) -> str:
    """All of them in `room` characters. The short ones whole: what they leave is for the others."""
    shares: dict[int, int] = {}
    left = room
    for waiting, (index, text) in zip(range(len(texts), 0, -1), sorted(enumerate(texts), key=lambda item: len(item[1].content)), strict=True):
        shares[index] = min(len(text.content), left // waiting)
        left -= shares[index]
    return "\n\n".join(_described(text, question, shares[index]) for index, text in enumerate(texts))


def _described(text: Text, question: str, room: int) -> str:
    size = len(text.content)
    if size <= room:
        return f'TEXT "{text.name}", WHOLE:\n{text.content}\nEND OF "{text.name}"'
    shown = excerpt(text.content, question, room)
    return f'TEXT "{text.name}", ONLY SOME PARTS ({len(shown)} of its {size} characters: the beginning and what has the words of the message):\n{shown}\nEND OF "{text.name}"'


def _words(text: str) -> list[str]:
    plain_text = unicodedata.normalize("NFKD", text.lower())
    return [word for word in _WORD.findall("".join(c for c in plain_text if not unicodedata.combining(c))) if len(word) >= MIN_WORD or word.isdigit()]


def excerpt(content: str, question: str, room: int) -> str:
    """The beginning, and then the parts that have the rarest words of the question, in their order."""
    beginning = content[: int(room * BEGINNING)]
    cut = beginning.rfind("\n")
    beginning = beginning[:cut] if cut > len(beginning) // 2 else beginning
    chunks = _chunks(content[len(beginning) :])
    wanted = set(_words(question))
    # "factura" also finds "facturas": the end of a word is not compared.
    stems = {word[: max(MIN_WORD, len(word) - 2)] for word in wanted}
    found = [{stem for stem in stems for word in set(_words(chunk)) if word.startswith(stem)} for chunk in chunks]
    often = Counter(stem for stems_here in found for stem in stems_here)
    points = [sum(math.log(1 + len(chunks) / often[stem]) for stem in here) for here in found]
    chosen: set[int] = set()
    left = room - len(beginning)
    for index in sorted(range(len(chunks)), key=lambda i: (-points[i], i)):
        cost = len(chunks[index]) + 8
        if cost <= left:
            chosen.add(index)
            left -= cost
    parts, before = [beginning], -1
    for index in sorted(chosen):
        parts.append(("" if index == before + 1 else "\n[...]\n") + chunks[index])
        before = index
    return "".join(parts) + ("" if before == len(chunks) - 1 else "\n[...]")


def _chunks(content: str) -> list[str]:
    """Pieces cut where a line ends, if there is one near."""
    chunks = []
    while content:
        end = len(content) if len(content) <= CHUNK else content.rfind("\n", CHUNK // 2, CHUNK) + 1 or content.rfind(" ", CHUNK // 2, CHUNK) + 1 or CHUNK
        chunks.append(content[:end])
        content = content[end:]
    return chunks

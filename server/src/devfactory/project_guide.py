"""The project guide: notes about a whole repository, so later answers start from knowing it.

The IDE reads the repository, sends it here piece by piece and keeps the notes next to the code. The server
writes one part per request and stores nothing:

    area       the notes about some files that belong together
    overview   the page about the whole project, written from the notes of its areas
"""

from __future__ import annotations

from dataclasses import dataclass

from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent
from devfactory.assist import SourceFile, parse_files, parse_text, render_files
from devfactory.config import Settings
from devfactory.files import AssistError, FileProtocolError, clean_answer

# part -> the role that writes it
PARTS = {"area": "assist_guide_area", "overview": "assist_guide_overview"}


@dataclass
class GuidePart:
    text: str
    tokens: int = 0


def guide_prompt(part: str, name: str, files: list[SourceFile]) -> str:
    label = "AREA" if part == "area" else "PROJECT"
    return f"{label}: {name}\n\nFILES:\n{render_files(files)}"


async def write_part(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> GuidePart:
    part = body.get("part")
    if not isinstance(part, str) or part not in PARTS:
        raise AssistError(f"'part' must be one of: {', '.join(PARTS)}")
    name = parse_text(body, "name", limit=500)
    files = parse_files(body, settings, required=True)
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = make_agent(settings, factory, PARTS[part])
    text = clean_answer(await ask_agent(agent, guide_prompt(part, name, files), meter))
    if not text:
        raise FileProtocolError("it is empty.")
    return GuidePart(text, meter.used)

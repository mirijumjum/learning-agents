"""A small model made to fill the gap at the cursor (fill in the middle), for the code suggested while typing.

Chat models can do it if they are asked nicely; these are trained for it, so they are quicker and guess better. They are
used through the plain "completions" of any server with the OpenAI API, such as vLLM. Each family of models marks the
gap with its own special words: FORMATS has them. To add a family, add it there and to FILL_FORMATS in devfactory.config.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from openai import AsyncOpenAI
from openai.types import Completion

from devfactory.config import Settings

TIMEOUT_SECONDS = 15  # later than this, the developer has gone on typing
MAX_TOKENS = 256


@dataclass(frozen=True)
class Snippet:
    """Code of another file that may help."""

    path: str
    text: str


@dataclass(frozen=True)
class FillFormat:
    prefix: str
    suffix: str
    middle: str
    end: tuple[str, ...]
    """What it writes when it has finished."""
    file: str = ""
    """What goes before each file, if it knows several. Without it, the others go first, with their path in a comment."""


FORMATS = {
    "qwen": FillFormat("<|fim_prefix|>", "<|fim_suffix|>", "<|fim_middle|>", ("<|endoftext|>", "<|fim_pad|>", "<|repo_name|>"), "<|file_sep|>"),
    "deepseek": FillFormat("<｜fim▁begin｜>", "<｜fim▁hole｜>", "<｜fim▁end｜>", ("<｜end▁of▁sentence｜>",)),
    "starcoder": FillFormat("<fim_prefix>", "<fim_suffix>", "<fim_middle>", ("<|endoftext|>", "<file_sep>")),
}


def fill_prompt(style: FillFormat, path: str, before: str, after: str, context: Sequence[Snippet]) -> str:
    marks = [mark for mark in (style.prefix, style.suffix, style.middle, style.file, *style.end) if mark]

    def plain(text: str) -> str:
        """Code with those words in it (this file, for one) would confuse the model."""
        for mark in marks:
            text = text.replace(mark, "")
        return text

    if style.file:
        others = "".join(f"{style.file}{plain(s.path)}\n{plain(s.text)}\n" for s in context)
        head = f"{others}{style.file}{plain(path)}\n{style.prefix}"
    else:
        head = style.prefix + "".join(f"# {plain(s.path)}\n{plain(s.text)}\n\n" for s in context) + (f"# {plain(path)}\n" if context else "")
    return f"{head}{plain(before)}{style.suffix}{plain(after)}{style.middle}"


class FillModel:
    def __init__(self, settings: Settings) -> None:
        filling = settings.filling
        self.model = filling.model
        self.style = FORMATS[filling.style]
        self.client = AsyncOpenAI(
            base_url=filling.url,
            api_key=filling.api_key or "not-needed",  # the SDK insists on one
            timeout=TIMEOUT_SECONDS,
            max_retries=0,
        )

    async def fill(self, path: str, before: str, after: str, context: Sequence[Snippet] = ()) -> tuple[str, int]:
        """What goes at the cursor, and the tokens it took."""
        prompt = fill_prompt(self.style, path, before, after, context)
        stop = [*self.style.end, *([self.style.file] if self.style.file else [])]
        if after.split("\n", 1)[0].strip():
            stop = [*stop[:3], "\n"]  # there is code to the right: only this line. Some servers take four at most
        body = {"model": self.model, "prompt": prompt, "max_tokens": MAX_TOKENS, "temperature": 0, "stop": stop}
        response = await self.client.post("/completions", cast_to=Completion, body=body)  # the SDK is retiring its method
        text = response.choices[0].text if response.choices else ""
        used = response.usage.total_tokens if response.usage else 0
        return text, used or (len(prompt) + len(text)) // 4


def create_fill_model(settings: Settings) -> FillModel | None:
    """None: there is none, and the "fast" model completes the code. Raises ConfigError if it is half configured."""
    if not settings.completions or not settings.filling.model:
        return None
    settings.filling.check()
    return FillModel(settings)

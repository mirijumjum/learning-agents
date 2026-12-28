"""Text for addresses."""

import re


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9-]", "-", text.lower())

"""Text for addresses, as the old program makes them."""

import re


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9-]", "-", text.lower())

"""The settings of the program. See NOTES.md."""

import json
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Settings:
    url: str
    timeout: int


def load(path: str | Path) -> Settings:
    values = json.loads(Path(path).read_text(encoding="utf-8"))
    return Settings(values["url"], values["timeout"])

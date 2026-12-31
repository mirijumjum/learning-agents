"""What the IDE sends and gets: files, changes, findings."""

from __future__ import annotations

from dataclasses import dataclass, field

from devfactory.tools import Call


@dataclass
class SourceFile:
    path: str
    content: str


@dataclass
class Selection:
    path: str
    text: str
    start_line: int = 0
    end_line: int = 0


@dataclass
class Change:
    path: str
    action: str  # "modify" | "create" | "delete"
    content: str = ""
    diff: str = ""


@dataclass
class Proposal:
    summary: str
    changes: list[Change] = field(default_factory=list)
    tokens: int = 0
    calls: list[Call] = field(default_factory=list)  # not a proposal yet: the model wants to look at the project
    same: bool = False  # it has code, but all of it is what the files already have


@dataclass
class Finding:
    path: str
    line: int
    severity: str
    message: str


@dataclass
class Review:
    summary: str
    findings: list[Finding] = field(default_factory=list)
    tokens: int = 0


@dataclass
class Summary:
    text: str
    tokens: int = 0

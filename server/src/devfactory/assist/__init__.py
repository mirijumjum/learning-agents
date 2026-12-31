"""The IDE assistant: answer a question, propose changes to files, review a diff.

Unlike a job, a request here is answered in the same HTTP call and nothing is written to disk:
the files arrive in the request, the proposal leaves in the response, and the developer decides in
the IDE what to apply.
"""

from devfactory.assist.actions import ask, review, summarize
from devfactory.assist.answers import clean_text
from devfactory.assist.models import SourceFile
from devfactory.assist.prompts import KINDS, ask_prompt, render_files
from devfactory.assist.proposing import propose
from devfactory.assist.requests import RULES, check_repo_path, parse_files, parse_text
from devfactory.assist.streaming import AskStream

__all__ = [
    "KINDS", "RULES", "AskStream", "SourceFile", "ask", "ask_prompt", "check_repo_path", "clean_text", "parse_files", "parse_text",
    "propose", "render_files", "review", "summarize",
]

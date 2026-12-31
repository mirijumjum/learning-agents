"""What the model is asked."""

from __future__ import annotations

import json

from devfactory.assist.models import Selection, SourceFile
from devfactory.assist.requests import parse_files, parse_guide, parse_selection, parse_text, rules_of
from devfactory.config import Settings
from devfactory.tools import Step

KINDS = {
    "edit": "Make the change the instruction describes.",
    "tests": "Write or extend automated tests for the code, with the test framework the project already uses. "
    "Do not change the code under test unless the instruction says so.",
    "fix": "Find and fix the bug or the compiler/test error described. Explain the cause in the summary.",
    "refactor": "Improve the structure without changing behaviour. Mention any risk in the summary.",
    "document": "Add or improve documentation comments and, if asked, documentation files. Do not change behaviour.",
}
# What a small model is told when the code it proposes is the one that is already there: it "fixes" what is right.
SAME_CODE = (
    "Your previous answer described a change, but the code in it is the same that the file already has, so it changes nothing. "
    "Read the code again, without taking for granted that something is wrong. If it already does what is asked, answer only with "
    "a SUMMARY, without blocks, that says so and what the code does now; you may name real improvements, if there are any. If "
    "something has to change, answer in the exact format, with a NEW part that is different from OLD."
)
JUST_ANSWER = (
    "Your previous answer had code, but it was the same that the file already has. The instruction is a question: answer it in "
    "words, in the SUMMARY and without blocks. Say what the code does well and name the specific improvements you would make, "
    "most useful first, each with its reason. Do not call wrong what is right."
)
NOTHING_NEW = (
    "The model proposed the same code that is already there, twice: there is probably nothing to fix in it. "
    "If something fails, say what you do, what you expect and what happens."
)
# Not just "none": a small model takes that as the files not existing, and does not look for them.
NO_FILES = "(none sent with this message; the project has more: if you have tools, look there for what you need)"


def render_files(files: list[SourceFile]) -> str:
    blocks = []
    for f in files:
        content = f.content if f.content.endswith("\n") else f.content + "\n"
        blocks.append(f"=== FILE: {f.path} ===\n{content}=== END FILE ===")
    return "\n".join(blocks)


def _selection_text(selection: Selection | None) -> str:
    if selection is None:
        return ""
    where = f" (lines {selection.start_line}-{selection.end_line})" if selection.start_line else ""
    return f"SELECTED FRAGMENT in {selection.path}{where}:\n<<<\n{selection.text}\n>>>\n\n"


def _guide_text(guide: str, rules: str = "") -> str:
    """What is known beforehand: the team's rules and the notes about the project."""
    parts = [
        ("RULES OF THE TEAM (follow them, unless the developer asks for something else)", rules),
        ("PROJECT GUIDE (notes written earlier about the whole project)", guide),
    ]
    return "".join(f"{title}:\n<<<\n{text}\n>>>\n\n" for title, text in parts if text)


def _known_text(files: list[SourceFile], guide: str, rules: str, title: str) -> str:
    """What changes least goes first: model servers do not read again a beginning they have just read (prefix caching).

    So: the rules, the files, the notes chosen for this message and, at the end, what is asked.
    """
    return f"{_guide_text('', rules)}{title}:\n{render_files(files) or NO_FILES}\n\n{_guide_text(guide)}"


def ask_prompt(question: str, files: list[SourceFile], selection: Selection | None, guide: str = "", rules: str = "") -> str:
    return f"{_known_text(files, guide, rules, 'FILES')}{_selection_text(selection)}QUESTION:\n{question}"


def propose_prompt(
    instruction: str,
    kind: str,
    files: list[SourceFile],
    selection: Selection | None,
    history: list[dict[str, str]],
    guide: str = "",
    rules: str = "",
) -> str:
    earlier = ""
    if history:
        lines = [f"- Round {i}: {r['instruction']}" + (f" -> {r['summary']}" if r["summary"] else "")
                 for i, r in enumerate(history, 1)]
        earlier = "EARLIER ROUNDS (the files above are how the code is now, with what was changed in them; if a note does not agree with the files, the files are right):\n" + "\n".join(lines) + "\n\n"
    find = "" if files else "No files were sent: find them with your tools.\n\n"
    return (
        f"{_known_text(files, guide, rules, 'FILES YOU MAY CHANGE')}{find}{_selection_text(selection)}{earlier}"
        f"KIND OF CHANGE: {kind}. {KINDS[kind]}\n\nINSTRUCTION:\n{instruction}"
    )


def review_prompt(diff: str, files: list[SourceFile], request: str, rules: str = "") -> str:
    extra = _guide_text("", rules) + (f"REQUEST:\n{request}\n\n" if request else "")
    context = f"\n\nFULL FILES FOR CONTEXT:\n{render_files(files)}" if files else ""
    return f"{extra}DIFF:\n{diff}{context}"


def summary_prompt(task: str, steps: list[Step]) -> str:
    rounds = []
    for number, step in enumerate(steps, 1):
        lines = [f"--- Step {number} ---", *([step.text] if step.text else [])]
        lines += [f"{call.name}({json.dumps(call.arguments, ensure_ascii=False)})\n<<<\n{step.results[call.id]}\n>>>" for call in step.calls]
        rounds.append("\n".join(lines))
    return f"TASK:\n{task}\n\nWORK SO FAR:\n" + "\n\n".join(rounds)


def question_prompt(settings: Settings, body: dict) -> str:
    question = parse_text(body, "question")
    files = parse_files(body, settings, required=False)
    return ask_prompt(question, files, parse_selection(body), parse_guide(body), rules_of(body))


def task_prompt(settings: Settings, body: dict) -> str:
    task = parse_text(body, "question")
    files = parse_files(body, settings, required=False)
    environment = parse_text(body, "environment", required=False)
    return (
        f"TASK:\n{task}\n\nENVIRONMENT:\n{environment or '(unknown)'}\n\n{_guide_text(parse_guide(body), rules_of(body))}"
        f"{_selection_text(parse_selection(body))}FILES THE DEVELOPER SENT:\n{render_files(files) or NO_FILES}"
    )

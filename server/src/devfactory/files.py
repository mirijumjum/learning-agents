"""The file protocol between agents and the code, and the path rules that agents cannot bypass.

Agents answer with blocks like::

    === FILE: app/core.py ===
    ...content...
    === END FILE ===

Plain text markers work with small local models too, unlike strict JSON with escaped source code.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path, PurePosixPath

_BLOCK = re.compile(r"^=== FILE: *(.+?) *===[ \t]*\n(.*?)^=== END FILE ===[ \t]*$", re.DOTALL | re.MULTILINE)
_OPENING = re.compile(r"^=== FILE:", re.MULTILINE)
_THINK = re.compile(r"<think>.*?</think>", re.DOTALL)
_WRAPPING_FENCE = re.compile(r"\A```[\w+-]*[ \t]*\n(.*?)\n?```\s*\Z", re.DOTALL)
_SEGMENT = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]*")


class FileProtocolError(ValueError):
    """The agent's answer cannot be turned into files. The message is sent back to the agent."""


class AssistError(ValueError):
    """The request is not valid. The message goes back to the IDE."""


def clean_answer(text: str) -> str:
    """Remove reasoning traces and a code fence that wraps the whole answer."""
    text = _THINK.sub("", text).replace("\r\n", "\n").strip()
    fenced = _WRAPPING_FENCE.match(text)
    return fenced.group(1).strip() if fenced else text


def check_path(path: str, prefix: str) -> str:
    """Return the normalised path if it is a plain relative path under `prefix`."""
    candidate = path.strip().strip("`").replace("\\", "/")
    parts = PurePosixPath(candidate).parts
    if not candidate.startswith(prefix) or not parts or not all(_SEGMENT.fullmatch(p) for p in parts):
        raise FileProtocolError(f"Path {path!r} is not allowed: every file must be a relative path under {prefix!r}.")
    return "/".join(parts)


def parse_files(answer: str, prefix: str) -> dict[str, str]:
    answer = _THINK.sub("", answer).replace("\r\n", "\n")
    blocks = _BLOCK.findall(answer)
    if not blocks:
        raise FileProtocolError("No complete '=== FILE: path ===' ... '=== END FILE ===' block found.")
    if len(_OPENING.findall(answer)) != len(blocks):
        raise FileProtocolError("A file block is not closed with '=== END FILE ===' (the answer may be cut off).")
    files: dict[str, str] = {}
    rejected: list[FileProtocolError] = []
    for path, body in blocks:
        try:
            files[check_path(path, prefix)] = clean_answer(body) + "\n"
        except FileProtocolError as exc:
            rejected.append(exc)  # never written; small models often echo back files they were shown
    if not files:
        raise rejected[0]
    return files


def write_files(root: Path, files: dict[str, str]) -> None:
    for relative, content in files.items():
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def syntax_errors(files: dict[str, str]) -> list[str]:
    """Parse (never execute) the Python files."""
    errors = []
    for path, content in files.items():
        if path.endswith(".py"):
            try:
                ast.parse(content)
            except SyntaxError as exc:
                errors.append(f"{path}:{exc.lineno}: {exc.msg}")
    return errors


def public_api(files: dict[str, str]) -> str:
    """Signatures and docstrings of the public functions and classes, without the implementation.

    Testers receive this instead of the source, so they test the task and not whatever the code does.
    """

    def signature(node: ast.FunctionDef | ast.AsyncFunctionDef, indent: str) -> str:
        prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
        returns = f" -> {ast.unparse(node.returns)}" if node.returns else ""
        doc = ast.get_docstring(node)
        body = f'"""{doc}"""' if doc else "..."
        return f"{indent}{prefix} {node.name}({ast.unparse(node.args)}){returns}:\n{indent}    {body}"

    functions = (ast.FunctionDef, ast.AsyncFunctionDef)
    sections = []
    for path, content in sorted(files.items()):
        if not path.endswith(".py"):
            continue
        try:
            tree = ast.parse(content)
        except SyntaxError:
            continue
        parts = []
        for node in tree.body:
            if isinstance(node, functions) and not node.name.startswith("_"):
                parts.append(signature(node, ""))
            elif isinstance(node, ast.ClassDef) and not node.name.startswith("_"):
                fields = [f"    {ast.unparse(n)}" for n in node.body if isinstance(n, ast.AnnAssign)]
                methods = [
                    signature(n, "    ")
                    for n in node.body
                    if isinstance(n, functions) and (not n.name.startswith("_") or n.name == "__init__")
                ]
                bases = f"({', '.join(ast.unparse(b) for b in node.bases)})" if node.bases else ""
                parts.append("\n".join([f"class {node.name}{bases}:", *fields, *methods] or ["    ..."]))
        module = path.removesuffix(".py").replace("/", ".").removesuffix(".__init__")
        if parts:
            sections.append(f"# module {module}\n" + "\n\n".join(parts))
    return "\n\n".join(sections) or "# No public functions or classes found."


def render(files: dict[str, str]) -> str:
    """Files in the same block format, to show them to an agent."""
    return "\n".join(f"=== FILE: {path} ===\n{content}=== END FILE ===" for path, content in sorted(files.items()))

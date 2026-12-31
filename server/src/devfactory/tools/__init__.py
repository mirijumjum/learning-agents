"""The tools a model can use while it works for a developer. They run in the IDE, never here.

The server only tells the model they exist. When the model wants one, its call goes back to the IDE as the
answer; the IDE runs it on the developer's machine (it decides what may be read) and sends the request again
with everything done so far in `steps`. So the server keeps nothing between calls, and has no access to the code.

    request   {..., "tools": ["read_file", ...], "steps": [{"text", "calls", "results"}, ...], "last": false}
    answer    {"calls": [{"id", "name", "arguments"}], ...}   or the final one

A result is {"id", "text"} and, if the server says "screenshots" and the tool took one, "image": a JPEG in base64.

READING only look at the project: any assistant may have them. ACTING change a copy of the project, run commands or
talk to the developer: only the agent mode has them, and the IDE asks for permission. The IDE can also bring tools of its
own in `external` (MCP servers of the developer). To add one: describe it in `catalog`, and run it in the IDE (VS Code:
src/projectTools.ts for READING, src/core/agentTools.ts for ACTING).
"""

from devfactory.tools.agent import ToolAgent
from devfactory.tools.catalog import ACTING, READING
from devfactory.tools.steps import Call, Step, ToolUse, parse_steps, parse_tool_use

__all__ = [
    "ACTING", "READING", "Call", "Step", "ToolAgent", "ToolUse", "parse_steps", "parse_tool_use",
]

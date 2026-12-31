"""The tools that the model is told about. Their descriptions are part of what it reads."""

from __future__ import annotations

from agent_framework import FunctionTool


def _text(description: str) -> dict[str, str]:
    return {"type": "string", "description": description}


def _number(description: str) -> dict[str, str]:
    return {"type": "integer", "description": description}


def _list(description: str, items: dict[str, object]) -> dict[str, object]:
    return {"type": "array", "description": description, "items": items}


def _tool(name: str, description: str, /, *, required: tuple[str, ...] = (), **parameters: dict[str, object]) -> FunctionTool:
    schema = {"type": "object", "properties": parameters, "required": list(required), "additionalProperties": False}
    return FunctionTool(name=name, description=description, input_model=schema)  # no function: only declared


READING = {tool.name: tool for tool in (
    _tool(
        "list_files",
        "List the files of the project, optionally only those of a folder or whose path contains some text.",
        folder=_text("Folder, relative to the project root. Leave it out for the whole project."),
        contains=_text("Only paths that contain this text, for example 'test' or '.sql'."),
    ),
    _tool(
        "search_code",
        "Search the contents of the project's files, ignoring case. Gives path:line: text of each match.",
        required=("query",),
        query=_text("The exact text to look for: a name, a message, a route..."),
        regex={"type": "boolean", "description": "True if the query is an extended regular expression, such as '(load|save)_total'. It has no lookaheads."},
        files=_text("Only files like this: '*.cs', or 'src/**/*.ts' for a path from the project root."),
        folder=_text("Only inside this folder, relative to the project root."),
        context=_number("How many lines to show before and after each match, up to 5. None if left out."),
    ),
    _tool(
        "read_file",
        "Read a file of the project. Leave the lines out to read it whole: needed before changing it.",
        required=("path",),
        path=_text("Path relative to the project root."),
        start_line=_number("First line, from 1."),
        end_line=_number("Last line, included."),
    ),
    _tool(
        "file_outline",
        "The classes, functions and other names of a file, each with its lines: to know what a long file has, and which lines to read.",
        required=("path",),
        path=_text("Path relative to the project root."),
    ),
    _tool(
        "find_definition",
        "Where a class, function, method or variable is defined, from the IDE's knowledge of the language.",
        required=("name",),
        name=_text("The exact name."),
    ),
    _tool(
        "find_references",
        "Everywhere a class, function, method or variable is used, from the IDE's knowledge of the language. "
        "Use it before changing a signature or behaviour.",
        required=("path", "line", "name"),
        path=_text("A file where the name appears."),
        line=_number("The line where it appears, from 1."),
        name=_text("The exact name."),
    ),
    _tool(
        "find_implementations",
        "The classes that implement an interface or extend a class, or the methods that implement or override another, from "
        "the IDE's knowledge of the language.",
        required=("path", "line", "name"),
        path=_text("A file where the name appears."),
        line=_number("The line where it appears, from 1."),
        name=_text("The exact name."),
    ),
    _tool(
        "find_calls",
        "The functions that call a function or method, or those it calls, from the IDE's knowledge of the language.",
        required=("path", "line", "name"),
        path=_text("A file where the name appears."),
        line=_number("The line where it appears, from 1."),
        name=_text("The exact name."),
        direction={"type": "string", "enum": ["callers", "callees"], "description": "callers (who calls it) if left out."},
    ),
    _tool(
        "database_schema",
        "The tables of the project's database, with their columns and relations. Never its data.",
        contains=_text("Only the parts that contain this text, for example the name of a table."),
    ),
    _tool(
        "list_problems",
        "The compiler and linter errors and warnings the IDE shows now.",
        path=_text("Only those of this file. Leave it out for the whole project."),
    ),
    _tool(
        "git_history",
        "The latest commits of the project or of one file: hash, date and subject.",
        path=_text("Only the commits that touched this file or folder."),
    ),
    _tool(
        "git_changes",
        "What a commit changed, or the changes not committed yet.",
        commit=_text("Hash of the commit. Leave it out for the uncommitted changes."),
    ),
)}
ACTING = {tool.name: tool for tool in (
    _tool(
        "edit_file",
        "Replace a piece of a file. old_text must be exactly as in the file, spaces included, and appear only once.",
        required=("path", "old_text", "new_text"),
        path=_text("Path relative to the project root."),
        old_text=_text("The text to replace, with enough lines around it to be unique."),
        new_text=_text("What to put in its place. Empty deletes it."),
    ),
    _tool(
        "write_file",
        "Create a file, or replace all its content.",
        required=("path", "content"),
        path=_text("Path relative to the project root."),
        content=_text("The complete content."),
    ),
    _tool("delete_file", "Delete a file.", required=("path",), path=_text("Path relative to the project root.")),
    _tool(
        "rename_symbol",
        "Rename a class, function, method or variable everywhere, with the IDE's knowledge of the language.",
        required=("path", "line", "name", "new_name"),
        path=_text("A file where the name appears."),
        line=_number("The line where it appears, from 1."),
        name=_text("The name it has now."),
        new_name=_text("The new name."),
    ),
    _tool("run_check", "Run the project's tests or build, and get the end of the output."),
    _tool(
        "run_tests",
        "Run only some tests of the project: those of some files, those with a name, or both. Gives the tests that fail, and "
        "the end of the output. It does not stand for run_check, which tries everything.",
        files=_list("The test files, relative to the project root.", {"type": "string"}),
        name=_text("Only the tests with this in their name. A single word, without spaces."),
    ),
    _tool(
        "run_command",
        "Run a command in the project's folder, and get the end of its output. It cannot answer questions.",
        required=("command", "reason"),
        command=_text("The command, for the shell named in ENVIRONMENT."),
        reason=_text("Why it is needed, in a few words, in the language of the task: the developer reads it."),
        minutes=_number("Longest time it may take. 5 if left out, 15 at most."),
    ),
    _tool(
        "prove_fix",
        "Show that a bug is fixed: runs the command on the project as it was before your changes, with only the test files "
        "added, where it must fail, and then on your work, where it must pass. The developer sees the result.",
        required=("tests", "command"),
        tests=_list("The test files you wrote or changed for this bug, relative to the project root.", {"type": "string"}),
        command=_text("The command that runs only those tests, for the shell named in ENVIRONMENT."),
    ),
    _tool(
        "start_app",
        "Start the application, or another program that keeps running, and leave it on while you try it. With a port, it "
        "waits until the application listens there. It is stopped when the task ends.",
        required=("command", "reason"),
        command=_text("The command, for the shell named in ENVIRONMENT."),
        reason=_text("Why it is needed, in a few words, in the language of the task: the developer reads it."),
        port=_number("The port it listens on, if it does. It must be free: choose another if the usual one is taken."),
    ),
    _tool(
        "call_app",
        "Send an HTTP request to an application you have started, and get its status, headers and body.",
        required=("url",),
        url=_text("The address: http://localhost:PORT/... with the port you gave to start_app."),
        method={"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"], "description": "GET if left out."},
        headers={"type": "object", "description": "Extra headers.", "additionalProperties": {"type": "string"}},
        body=_text("The body. It goes as application/json unless the headers say otherwise."),
    ),
    _tool(
        "look_at_page",
        "Open a page of an application you have started in a real browser, and get what it shows once its scripts have run, "
        "the errors of its console and the requests that failed. With a model that sees images, a screenshot too.",
        required=("url",),
        url=_text("The address: http://localhost:PORT/... with the port you gave to start_app."),
        phone={"type": "boolean", "description": "True to see it as on a phone."},
    ),
    _tool(
        "app_output",
        "What the application you started has written since you last looked, and whether it is still running.",
        id=_text("Which one, as start_app named it. Leave it out for the last one."),
    ),
    _tool(
        "stop_app",
        "Stop an application you started, for example to start it again with your changes.",
        id=_text("Which one, as start_app named it. Leave it out for the last one."),
    ),
    _tool(
        "read_page",
        "Read a web page, such as the documentation of a library. Gives its text, with its links. The developer has to allow it.",
        required=("url", "reason"),
        url=_text("The complete address, with https://."),
        reason=_text("Why it is needed, in a few words, in the language of the task: the developer reads it."),
        part=_number("A long page comes in parts: which one, from 1."),
    ),
    _tool(
        "update_plan",
        "Show the developer the steps of the task and how far you are. Send the whole list every time.",
        required=("steps",),
        steps=_list("The steps, in order.", {
            "type": "object",
            "properties": {
                "text": _text("The step, in a few words, in the language of the task."),
                "status": {"type": "string", "enum": ["pending", "doing", "done"]},
            },
            "required": ["text", "status"],
        }),
    ),
    _tool(
        "propose_plan",
        "Show the developer the plan of the task and wait: they approve it, change it or say no. Until they approve one, "
        "nothing can be changed.",
        required=("steps",),
        steps=_list("What you will do, in order, each in a sentence, in the language of the task.", {"type": "string"}),
        notes=_text("Only if needed: decisions you made or doubts, in one or two sentences."),
    ),
    _tool(
        "ask_developer",
        "Ask the developer to decide something important that you cannot find out.",
        required=("question",),
        question=_text("One question, in the language of the task."),
        options=_list("Up to 4 short answers to choose from.", {"type": "string"}),
    ),
    _tool(
        "remember",
        "Write down a lasting fact about the project, for all later conversations of the team.",
        required=("note",),
        note=_text("The fact, in one sentence."),
    ),
    _tool(
        "ask_helpers",
        "Give independent searches or questions about the code to helpers that work at the same time. They only read, "
        "see the project as it was before your changes, and know nothing of this conversation.",
        required=("questions",),
        questions=_list("Up to 4 complete questions, each with everything the helper needs to know.", {"type": "string"}),
    ),
    _tool(
        "share_work",
        "Give independent parts of the changes to helpers that work at the same time, each in its own copy of your work as it "
        "is now. Their changes are then put together with yours. They know nothing of this conversation, so say it all. No two "
        "parts may touch the same files.",
        required=("parts",),
        parts=_list("From 2 to 4 parts.", {
            "type": "object",
            "properties": {
                "title": _text("The part, in a few words, in the language of the task."),
                "task": _text("Everything the helper needs: what to change, in which files, the names to use and what must stay as it is."),
                "simple": {"type": "boolean", "description": "True if it is routine work: a quicker model does it, if there is one."},
            },
            "required": ["title", "task"],
        }),
    ),
)}

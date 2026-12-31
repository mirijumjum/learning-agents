"""`devfactory check`: tries every setting for real, before anybody depends on it."""

from __future__ import annotations

import time
from collections.abc import Callable

from devfactory.agents import Meter, ask_agent, make_agent
from devfactory.assist import ask_prompt, clean_text
from devfactory.config import Settings
from devfactory.errors import describe_failure
from devfactory.model_link import ModelLink
from devfactory.fill import create_fill_model
from devfactory.signin import CompanySignIn, SignInUnavailable
from devfactory.teams.connector import Connector, TeamsUnavailable
from devfactory.tools import READING, Call, Step, ToolAgent, ToolUse

SLOW_SECONDS = 1.5  # for code suggested while typing
# One role per tier, so both models are tried.
SAMPLE_ROLES = {"strong": "assist_ask", "fast": "translator"}

# A question that can only be answered with a tool, and what the tool finds.
TOOL = "read_file"
TOOL_QUESTION = ask_prompt("What is the code written in notes/code.txt? Answer only with the code.", [], None)
TOOL_CODE = "DUCK-4711"


async def check(settings: Settings, say: Callable[[str], None] = print) -> bool:
    """Prints what works and what does not. Raises ConfigError if a setting is missing or wrong."""
    settings.check_server()
    link = ModelLink(settings)
    settings, client_factory = link.settings, link.client_factory
    say(f"ok    settings: {settings.mode} mode, listening on {settings.host}:{settings.port}")
    results = [await _check_sign_in(settings, say), await _check_teams(settings, say), await _check_filling(settings, say)]
    models = settings.models
    answers = await _check_model(settings, client_factory, "strong", models.strong, say)
    results.append(answers)
    if answers:
        found = await link.look()  # now that it is loaded, some model servers say how much it reads
        if found.context:
            settings = link.settings
            say(f"ok    context: {found.context} tokens; answers of up to {settings.max_output_tokens}, and {settings.guide_chars} characters of code at a time")
        results.append(await _check_tools(settings, client_factory, say))
    if models.fast != models.strong:
        results.append(await _check_model(settings, client_factory, "fast", models.fast, say))
    return all(results)


async def _check_sign_in(settings: Settings, say: Callable[[str], None]) -> bool:
    if not settings.sign_in.enabled:
        say("--    sign-in: off (only for this machine, or the demo mode with a token)")
        return True
    try:
        info = await CompanySignIn(settings.sign_in).client_info()
    except SignInUnavailable as exc:
        say(f"FAIL  sign-in: {exc}")
        return False
    say(f"ok    sign-in: {info['issuer']}, for {', '.join(settings.sign_in.email_domains)}")
    return True


async def _check_teams(settings: Settings, say: Callable[[str], None]) -> bool:
    if not settings.teams.enabled:
        say("--    Teams: off (DEVFACTORY_TEAMS_APP_ID)")
        return True
    try:
        await Connector(settings.teams).token()
    except TeamsUnavailable as exc:
        say(f"FAIL  Teams: {exc}")
        return False
    say("ok    Teams: Microsoft accepts the application and its certificate")
    return True


async def _check_model(settings: Settings, client_factory, tier: str, model: str, say: Callable[[str], None]) -> bool:
    started = time.monotonic()
    agent = make_agent(settings, client_factory, SAMPLE_ROLES[tier])
    try:
        await ask_agent(agent, ask_prompt("Answer with the word: ready", [], None), Meter(settings.max_tokens_per_job))
    except Exception as exc:
        say(f"FAIL  {tier} model {model}: {describe_failure(exc)[1]}")
        return False
    say(f"ok    {tier} model {model}: answered in {time.monotonic() - started:.1f} s")
    return True


async def _check_filling(settings: Settings, say: Callable[[str], None]) -> bool:
    """The model that completes code while typing, if there is one for that."""
    model = create_fill_model(settings)
    if model is None:
        say(f"--    code while typing: {'the fast model (DEVFACTORY_COMPLETION_MODEL sets one made for it)' if settings.completions else 'switched off (DEVFACTORY_COMPLETIONS)'}")
        return True
    started = time.monotonic()
    try:
        text, _ = await model.fill("sample.py", "def add(first, second):\n    return first", "\n")
    except Exception as exc:
        say(f"FAIL  code while typing, {model.model}: {describe_failure(exc)[1]}")
        return False
    seconds = time.monotonic() - started
    if "second" not in text:
        say(f"WARN  code while typing, {model.model}: it did not complete an easy line. Look at DEVFACTORY_COMPLETION_FORMAT ({settings.filling.style}).")
    elif seconds > SLOW_SECONDS:
        say(f"WARN  code while typing, {model.model}: {seconds:.1f} s is too slow to be of use while typing.")
    else:
        say(f"ok    code while typing, {model.model}: answered in {seconds:.1f} s")
    return True


async def _check_tools(settings: Settings, client_factory, say: Callable[[str], None]) -> bool:
    """Whether the strong model can look at the developer's project. If it cannot, the rest still works: a warning."""
    if settings.mode == "demo" or not settings.tools:
        say(f"--    tools: {'the demo only imitates them' if settings.tools else 'switched off (DEVFACTORY_TOOLS)'}")
        return True
    started = time.monotonic()
    try:
        problem = await _tools_problem(settings, client_factory)
    except Exception as exc:
        say(f"FAIL  tools: {describe_failure(exc)[1]} It only fails with tools: DEVFACTORY_TOOLS=false does without them.")
        return False
    if problem:
        say(f"WARN  tools: {problem}")
    else:
        say(f"ok    tools: the model can look at the project, tried in {time.monotonic() - started:.1f} s")
    return True


async def _tools_problem(settings: Settings, client_factory) -> str | None:
    """Tries them as Patogramer does: streamed for questions, in one piece for changes."""
    meter = Meter(settings.max_tokens_per_job)

    async def ask(streamed: bool, *steps: Step) -> tuple[ToolAgent, str]:
        agent = ToolAgent(settings, client_factory, "assist_ask", ToolUse((READING[TOOL],), list(steps)), meter)
        if streamed:
            answer = "".join([piece async for piece in agent.stream(TOOL_QUESTION)])
        else:
            answer = await agent.ask(TOOL_QUESTION)
        return agent, clean_text(answer)

    for streamed in (False, True):
        agent, answer = await ask(streamed)
        if problem := _call_problem(agent, answer):
            return problem
    results = {call.id: f"=== FILE: notes/code.txt ===\n{TOOL_CODE}\n=== END FILE ===" for call in agent.calls}
    _, answer = await ask(True, Step(answer, agent.calls, results))
    if TOOL_CODE not in answer:
        return "the model asks for them but ignores what they find. Another model would work better."
    return None


def _call_problem(agent: ToolAgent, answer: str) -> str | None:
    if not agent.takes_tools:
        return (
            "the model or its server does not take them, so answers only use the files each message brings and there is no agent mode. Choose a model "
            "with tools; vLLM also needs --enable-auto-tool-choice and --tool-call-parser, and llama.cpp needs --jinja."
        )
    if any(_is_right(call) for call in agent.calls):
        return None
    if agent.calls:
        return "the model asks for them wrongly. Try another model, or set DEVFACTORY_TOOLS=false."
    if TOOL in answer:
        return (
            "the model asks for them as plain text, which would show up in the chat. Set the model server's tool call parser "
            "to the one of this model (--tool-call-parser in vLLM), choose another model, or set DEVFACTORY_TOOLS=false."
        )
    return "the model takes them but did not use them when it needed to. Another model would work better."


def _is_right(call: Call) -> bool:
    return call.name == TOOL and "code.txt" in str(call.arguments.get("path", ""))

"""Proposing changes: the answer is checked, and asked again when it cannot be used."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from devfactory.agents import ClientFactory, Meter, parse_tier
from devfactory.assist.answers import broken_by, clean_text, parse_proposal
from devfactory.assist.models import Proposal, SourceFile
from devfactory.assist.prompts import JUST_ANSWER, KINDS, NOTHING_NEW, SAME_CODE, propose_prompt
from devfactory.assist.requests import parse_files, parse_guide, parse_history, parse_selection, parse_text, rules_of
from devfactory.assist.streaming import written
from devfactory.config import Settings
from devfactory.files import AssistError, FileProtocolError
from devfactory.tools import ToolAgent, parse_tool_use


Tell = Callable[[str | None], Awaitable[None]]


class _WantsToLook(Exception):
    """There is no proposal yet: the model wants to look at the project first."""


class _Proposer:
    """Asks the model as many times as it takes. `tell` gets the text as it is written, and None if it has to be written again."""

    def __init__(self, agent: ToolAgent, files: list[SourceFile], tell: Tell | None) -> None:
        self._agent = agent
        self._files = files
        self._tell = tell
        self._asked = False

    async def ask(self, prompt: str) -> Proposal:
        if self._asked and self._tell:
            await self._tell(None)
        self._asked = True
        answer = await written(self._agent, prompt, self._tell)
        if self._agent.calls:
            raise _WantsToLook(clean_text(answer))
        return parse_proposal(answer, self._files)

    async def usable(self, prompt: str) -> Proposal:
        """With one retry that says the reason: models sometimes cut a block or echo a forbidden path."""
        try:
            return await self.ask(prompt)
        except FileProtocolError as exc:
            return await self.ask(f"{prompt}\n\nYour previous answer could not be used: {exc}\nAnswer again in the exact format.")

    async def different(self, prompt: str) -> Proposal:
        """When it proposed what is already there."""
        proposal = await self.ask(prompt)
        if proposal.same:
            proposal.summary = NOTHING_NEW  # not a fix that does not exist, that the next round would take for true
        return proposal

    async def compiling(self, prompt: str, proposal: Proposal) -> Proposal:
        """The proposal, or a better one if it breaks a file. If there is none, it says so."""
        error = broken_by(proposal, self._files)
        if not error:
            return proposal
        try:
            again = await self.ask(f"{prompt}\n\nWith your previous answer the code does not compile: {error}\nAnswer again, whole and in the exact format.")
        except FileProtocolError:
            again = proposal
        if again.changes:
            proposal = again
        if error := broken_by(proposal, self._files):
            proposal.summary += f"\n\n**Careful, this does not compile yet** ({error})."
        return proposal


async def propose(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None, tell: Tell | None = None) -> Proposal:
    """`tell` gets the text as it is written, and None if it has to be written again."""
    instruction = parse_text(body, "instruction")
    kind = body.get("kind", "edit")
    if kind not in KINDS:
        raise AssistError(f"'kind' must be one of: {', '.join(KINDS)}")
    use = parse_tool_use(body, settings)
    files = parse_files(body, settings, required=not use.tools)
    # Files the model read whole with its tools: it may change them too.
    known = {f.path.lower() for f in files}
    opened = [f for f in parse_files(body, settings, required=False, name="opened") if f.path.lower() not in known]
    selection, history, guide, rules = parse_selection(body), parse_history(body), parse_guide(body), rules_of(body)
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = ToolAgent(settings, factory, "assist_propose", use, meter, parse_tier(body))
    proposer = _Proposer(agent, files + opened, tell)
    prompt = propose_prompt(instruction, kind, files, selection, history, guide, rules)
    try:
        proposal = await proposer.usable(prompt)
        if proposal.same:
            # What it said in earlier rounds is left out: a small model repeats it, right or wrong.
            asked = propose_prompt(instruction, kind, files, selection, [{**r, "summary": ""} for r in history], guide, rules)
            proposal = await proposer.different(f"{asked}\n\n{JUST_ANSWER if instruction.rstrip().endswith('?') else SAME_CODE}")
        proposal = await proposer.compiling(prompt, proposal)
    except _WantsToLook as wants:
        proposal = Proposal(str(wants), calls=agent.calls)
    proposal.tokens = meter.used
    return proposal

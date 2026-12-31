"""Answering a question, summing up the work of the agent and reviewing a diff."""

from __future__ import annotations

from devfactory.agents import ClientFactory, Meter, ask_agent, make_agent, parse_tier
from devfactory.assist.answers import clean_text, parse_review
from devfactory.assist.models import Review, Summary
from devfactory.assist.prompts import question_prompt, review_prompt, summary_prompt
from devfactory.assist.requests import parse_files, parse_text, rules_of
from devfactory.config import Settings
from devfactory.files import AssistError
from devfactory.tools import parse_steps


async def ask(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> tuple[str, int]:
    prompt = question_prompt(settings, body)
    meter = meter or Meter(settings.max_tokens_per_job)
    answer = await ask_agent(make_agent(settings, factory, "assist_ask", tier=parse_tier(body)), prompt, meter)
    return clean_text(answer), meter.used


async def summarize(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> Summary:
    """What the agent has found, decided and done in its first steps, so it can go on without them when they no longer fit."""
    task, steps = parse_text(body, "question"), parse_steps(body, settings)
    if not steps:
        raise AssistError("'steps' is required.")
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = make_agent(settings, factory, "assist_summary", tier=parse_tier(body))
    text = clean_text(await ask_agent(agent, summary_prompt(task, steps), meter))
    if not text:
        raise AssistError("The model wrote no summary.")
    return Summary(text, meter.used)


async def review(settings: Settings, factory: ClientFactory, body: dict, meter: Meter | None = None) -> Review:
    diff = parse_text(body, "diff", limit=settings.max_context_chars)
    request = parse_text(body, "request", required=False)
    files = parse_files(body, settings, required=False)
    meter = meter or Meter(settings.max_tokens_per_job)
    agent = make_agent(settings, factory, "assist_review", tier=parse_tier(body))
    result = parse_review(await ask_agent(agent, review_prompt(diff, files, request, rules_of(body)), meter))
    result.tokens = meter.used
    return result

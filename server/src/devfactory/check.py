"""`devfactory check`: tries every setting for real, before anybody depends on it."""

from __future__ import annotations

import time
from collections.abc import Callable

from devfactory.agents import Meter, ask_agent, make_agent
from devfactory.backends import create_client_factory
from devfactory.config import Settings
from devfactory.errors import describe_failure
from devfactory.signin import CompanySignIn, SignInUnavailable

# One role per tier, so both models are tried.
SAMPLE_ROLES = {"strong": "assist_ask", "fast": "translator"}


async def check(settings: Settings, say: Callable[[str], None] = print) -> bool:
    """Prints what works and what does not. Raises ConfigError if a setting is missing or wrong."""
    settings.check_server()
    client_factory = create_client_factory(settings)
    say(f"ok    settings: {settings.mode} mode, listening on {settings.host}:{settings.port}")
    results = [await _check_sign_in(settings, say)]
    models = settings.models
    results.append(await _check_model(settings, client_factory, "strong", models.strong, say))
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


async def _check_model(settings: Settings, client_factory, tier: str, model: str, say: Callable[[str], None]) -> bool:
    started = time.monotonic()
    agent = make_agent(settings, client_factory, SAMPLE_ROLES[tier])
    try:
        await ask_agent(agent, "QUESTION:\nAnswer with the word: ready\n\nFILES:\n(none)", Meter(settings.max_tokens_per_job))
    except Exception as exc:
        say(f"FAIL  {tier} model {model}: {describe_failure(exc)[1]}")
        return False
    say(f"ok    {tier} model {model}: answered in {time.monotonic() - started:.1f} s")
    return True

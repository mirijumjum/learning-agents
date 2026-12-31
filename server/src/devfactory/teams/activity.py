"""The messages of Teams (activities): what they must have and what can be known from them."""

from __future__ import annotations

from aiohttp import web

from devfactory.teams.connector import NotFromTeams


async def read_activity(request: web.Request) -> dict:
    """The activity of a request, with everything an answer needs."""
    try:
        activity = await request.json()
    except (ValueError, UnicodeDecodeError) as exc:
        raise NotFromTeams("it is not JSON") from exc
    return _checked(activity)


def _checked(activity: object) -> dict:
    if not isinstance(activity, dict) or not isinstance(activity.get("type"), str) or not isinstance(activity.get("serviceUrl"), str):
        raise NotFromTeams("it is not a message")
    for name in ("from", "recipient", "conversation"):
        if not isinstance(activity.get(name), dict) or not isinstance(activity[name].get("id"), str) or not activity[name]["id"]:
            raise NotFromTeams(f"the message has no {name!r}")
    for name in ("attachments", "membersAdded"):
        if not isinstance(activity.get(name) or [], list):
            raise NotFromTeams(f"{name!r} is not a list")
    return activity


def is_personal(activity: dict) -> bool:
    return activity["conversation"].get("conversationType") == "personal"


def tenant_of(activity: dict) -> str:
    data = activity.get("channelData")
    tenant = data.get("tenant") if isinstance(data, dict) else None
    return str((tenant.get("id") if isinstance(tenant, dict) else "") or activity["conversation"].get("tenantId") or "")

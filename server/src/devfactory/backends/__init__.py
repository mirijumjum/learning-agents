"""The model backends, one module per mode (DEVFACTORY_MODE).

A backend is a function that takes the settings and returns a ClientFactory: role -> chat client. To add one,
write its module, add it to BACKENDS and to MODES in devfactory.config, and give it a group of settings there.
"""

from __future__ import annotations

from collections.abc import Callable

from devfactory.agents import TIERS, ClientFactory
from devfactory.backends import demo, local, palantir
from devfactory.backends.watched import NamedClient, WatchedClient
from devfactory.config import Settings
from devfactory.metrics import Metrics

BACKENDS: dict[str, Callable[[Settings], ClientFactory]] = {
    "demo": demo.create,
    "local": local.create,
    "palantir": palantir.create,
}


# The other model of a mode, for when the usual ones fail (devfactory.backends.watched). None: there is none.
RESERVES: dict[str, Callable[[Settings], NamedClient | None]] = {
    "local": local.create_reserve,
    "palantir": palantir.create_reserve,
}


def create_client_factory(settings: Settings, metrics: Metrics | None = None) -> ClientFactory:
    """The clients of the mode in use, measured in `metrics`. Raises ConfigError if something is missing."""
    create = BACKENDS[settings.mode](settings)
    reserve = RESERVES[settings.mode](settings) if settings.mode in RESERVES else None
    if reserve is None and metrics is None:
        return create
    watched: dict[str, WatchedClient] = {}

    def watch(role: str, tier: str | None = None) -> WatchedClient:
        model = getattr(settings.models, tier or TIERS[role])
        if settings.mode == "demo":  # each role has its own client there
            return WatchedClient(NamedClient(model, create(role, tier)), None, metrics)
        if model not in watched:
            watched[model] = WatchedClient(NamedClient(model, create(role, tier)), reserve, metrics)
        return watched[model]

    return watch

"""The model backends, one module per mode (DEVFACTORY_MODE).

A backend is a function that takes the settings and returns a ClientFactory: role -> chat client. To add one,
write its module, add it to BACKENDS and to MODES in devfactory.config, and give it a group of settings there.
"""

from __future__ import annotations

from collections.abc import Callable

from devfactory.agents import ClientFactory
from devfactory.backends import demo, local, palantir
from devfactory.config import Settings

BACKENDS: dict[str, Callable[[Settings], ClientFactory]] = {
    "demo": demo.create,
    "local": local.create,
    "palantir": palantir.create,
}


def create_client_factory(settings: Settings) -> ClientFactory:
    """The clients of the mode in use. Raises ConfigError if something is missing."""
    return BACKENDS[settings.mode](settings)

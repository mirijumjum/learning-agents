"""All settings come from environment variables, so the same code runs on a laptop or the server.

The settings are grouped: how the server listens and limits work (Settings), one group per model backend
(PalantirSettings, LocalSettings) and the company sign-in (SignInSettings). The groups of the modes that are
not in use may stay filled in: DEVFACTORY_MODE alone decides which one works.
"""

from devfactory.config.backends import FillSettings, LocalSettings, ModelNames, PalantirSettings
from devfactory.config.company import SignInSettings, TeamsSettings
from devfactory.config.env import LANGUAGES, LOOPBACK_HOSTS, ConfigError, is_secure_url, parse_languages, with_path
from devfactory.config.settings import Settings

__all__ = [
    "LANGUAGES", "LOOPBACK_HOSTS", "ConfigError", "FillSettings", "LocalSettings", "ModelNames", "PalantirSettings",
    "Settings", "SignInSettings", "TeamsSettings", "is_secure_url", "parse_languages", "with_path",
]

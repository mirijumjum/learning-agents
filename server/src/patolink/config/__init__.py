"""All settings come from environment variables, so the same code runs on a laptop or the server.

The settings are grouped: how the server listens and limits work (Settings), one group per model backend
(PalantirSettings, LocalSettings) and the company sign-in (SignInSettings). The groups of the modes that are
not in use may stay filled in: PATOLINK_MODE alone decides which one works.
"""

from patolink.config.backends import FillSettings, LocalSettings, ModelNames, PalantirSettings
from patolink.config.company import SignInSettings, TeamsSettings
from patolink.config.env import LANGUAGES, LOOPBACK_HOSTS, ConfigError, adopt_old_names, is_secure_url, parse_languages, with_path
from patolink.config.settings import Settings

__all__ = [
    "LANGUAGES", "LOOPBACK_HOSTS", "ConfigError", "FillSettings", "LocalSettings", "ModelNames", "PalantirSettings",
    "Settings", "SignInSettings", "TeamsSettings", "adopt_old_names", "is_secure_url", "parse_languages", "with_path",
]

"""Reading the settings, and what the server refuses to start with."""

import dataclasses

import pytest

from devfactory.config import ConfigError, Settings, SignInSettings, is_secure_url

SIGN_IN = SignInSettings(issuer="https://login.example.com", client_id="app", email_domains=("company.com",))


def test_defaults_are_the_demo_on_this_machine():
    settings = Settings.from_env({})
    settings.check_server()
    assert (settings.mode, settings.host, settings.sign_in.enabled) == ("demo", "127.0.0.1", False)


def test_the_mode_chooses_among_settings_filled_in_side_by_side():
    env = {
        "DEVFACTORY_PALANTIR_MODEL_STRONG": "ri.big", "DEVFACTORY_PALANTIR_MODEL_FAST": "ri.small",
        "DEVFACTORY_LOCAL_MODEL_STRONG": "qwen", "DEVFACTORY_LOCAL_URL": "http://gpu:8000/v1/",
    }
    in_palantir = Settings.from_env({**env, "DEVFACTORY_MODE": "Palantir"})
    in_local = Settings.from_env({**env, "DEVFACTORY_MODE": "local"})
    assert (in_palantir.models.strong, in_palantir.models.fast) == ("ri.big", "ri.small")
    assert (in_local.models.strong, in_local.models.fast) == ("qwen", "qwen"), "one model is enough"
    assert in_local.local.url == "http://gpu:8000/v1"


@pytest.mark.parametrize("env, message", [
    ({"DEVFACTORY_MODE": "openai"}, "demo, local, palantir"),
    ({"DEVFACTORY_PORT": "http"}, "DEVFACTORY_PORT"),
    ({"DEVFACTORY_PALANTIR_API": "gemini"}, "DEVFACTORY_PALANTIR_API"),
    ({"DEVFACTORY_PROVIDER": "foundry"}, "DEVFACTORY_MODE"),
    ({"DEVFACTORY_FOUNDRY_AUTH": "user"}, "DEVFACTORY_SIGNIN_ISSUER"),
])
def test_wrong_or_old_variables_are_explained(env, message):
    with pytest.raises(ConfigError, match=message):
        Settings.from_env(env)


def test_secrets_are_not_printed():
    env = {"DEVFACTORY_API_TOKEN": "s3cret", "DEVFACTORY_PALANTIR_TOKEN": "s3cret",
           "DEVFACTORY_PALANTIR_CLIENT_SECRET": "s3cret", "DEVFACTORY_LOCAL_API_KEY": "s3cret"}
    assert "s3cret" not in repr(Settings.from_env(env))


@pytest.mark.parametrize("changes, message", [
    ({"mode": "palantir"}, "company account"),
    ({"mode": "local", "api_token": "t" * 32}, "company account"),
    ({"mode": "demo"}, "DEVFACTORY_API_TOKEN"),
    ({"mode": "local", "sign_in": SIGN_IN, "api_token": "short"}, "24 characters"),
    ({"mode": "local", "sign_in": SIGN_IN, "sandbox": "local"}, "SANDBOX"),
    ({"sign_in": dataclasses.replace(SIGN_IN, issuer="http://login.example.com")}, "https"),
    ({"sign_in": dataclasses.replace(SIGN_IN, client_id="")}, "CLIENT_ID"),
    ({"sign_in": dataclasses.replace(SIGN_IN, email_domains=())}, "EMAIL_DOMAINS"),
])
def test_an_unsafe_network_server_does_not_start(changes, message):
    with pytest.raises(ConfigError, match=message):
        Settings(host="0.0.0.0", **changes).check_server()


def test_a_safe_network_server_starts():
    Settings(host="0.0.0.0", mode="palantir", sign_in=SIGN_IN).check_server()
    Settings(host="0.0.0.0", mode="demo", api_token="t" * 32).check_server()


@pytest.mark.parametrize("url, secure", [
    ("https://a.com", True), ("http://localhost:3", True), ("http://127.0.0.1/x", True), ("http://a.com", False),
    ("http://localhost.evil.com", False), ("http://127.0.0.1@evil.com", False), ("", False),
])
def test_secure_urls(url, secure):
    assert is_secure_url(url) is secure

"""The company sign-in, against a stand-in for the identity service that signs real tokens."""

import asyncio
import json
import time

import jwt
import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from cryptography.hazmat.primitives.asymmetric import rsa

from devfactory.config import Settings, SignInSettings
from devfactory.server import create_app

API_TOKEN = "t" * 32
CLIENT_ID = "patogramer"


class FakeIdentityService:
    def __init__(self) -> None:
        self.keys: dict[str, rsa.RSAPrivateKey] = {}
        self.key_reads = 0
        self.issuer = ""
        self.add_key("key-1")

    def add_key(self, key_id: str) -> None:
        self.keys[key_id] = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def token(self, email: str = "ana@company.com", *, key_id: str = "key-1", key=None, **claims) -> str:
        body = {"iss": self.issuer, "aud": CLIENT_ID, "exp": time.time() + 600, "email": email, **claims}
        return jwt.encode({k: v for k, v in body.items() if v is not None}, key or self.keys[key_id],
                          algorithm="RS256", headers={"kid": key_id})

    async def discovery(self, request: web.Request) -> web.Response:
        return web.json_response({
            "issuer": self.issuer, "authorization_endpoint": f"{self.issuer}/authorize",
            "token_endpoint": f"{self.issuer}/token", "jwks_uri": f"{self.issuer}/keys",
            "device_authorization_endpoint": f"{self.issuer}/device",
        })

    async def jwks(self, request: web.Request) -> web.Response:
        self.key_reads += 1
        to_jwk = jwt.algorithms.RSAAlgorithm.to_jwk
        return web.json_response({
            "keys": [{**json.loads(to_jwk(key.public_key())), "kid": key_id, "use": "sig"} for key_id, key in self.keys.items()]
        })

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([web.get("/.well-known/openid-configuration", self.discovery), web.get("/keys", self.jwks)])
        return app


def run(tmp_path, scenario, **changes):
    """Runs scenario(client, identity) against a server whose developers sign in with `identity`."""

    async def main():
        identity = FakeIdentityService()
        async with TestServer(identity.app()) as service:
            identity.issuer = str(service.make_url("")).rstrip("/")
            sign_in = SignInSettings(issuer=identity.issuer, client_id=CLIENT_ID, email_domains=("company.com",))
            settings = Settings(mode="demo", data_dir=tmp_path, sign_in=sign_in, api_token=API_TOKEN, **changes)
            async with TestClient(TestServer(create_app(settings))) as client:
                return await scenario(client, identity)

    return asyncio.run(main())


async def whoami(client: TestClient, token: str = "") -> tuple[int, dict]:
    response = await client.get("/v1/whoami", headers={"Authorization": f"Bearer {token}"} if token else {})
    return response.status, await response.json()


def test_the_ide_learns_how_to_sign_in_and_who_it_is(tmp_path):
    async def scenario(client, identity):
        info = await (await client.get("/v1/info")).json()
        return identity.issuer, info, await whoami(client, identity.token("Ana@Company.com")), identity.key_reads

    issuer, info, (status, me), key_reads = run(tmp_path, scenario)
    assert (info["mode"], info["auth"]) == ("demo", "company")
    assert info["sign_in"] == {
        "issuer": issuer, "authorize_url": f"{issuer}/authorize", "token_url": f"{issuer}/token", "client_id": CLIENT_ID,
        "scopes": "openid email profile offline_access", "redirect_uri": "http://127.0.0.1:51789/callback",
        "device_url": f"{issuer}/device",
    }
    assert (status, me["user"], me["auth"]) == (200, "ana@company.com", "company")
    assert key_reads == 1


def test_accounts_without_the_email_claim_use_their_user_name(tmp_path):
    async def scenario(client, identity):
        return await whoami(client, identity.token(None, preferred_username="luis@company.com"))

    status, me = run(tmp_path, scenario)
    assert (status, me["user"]) == (200, "luis@company.com")


@pytest.mark.parametrize("claims, message", [
    ({"email": "ana@gmail.com"}, "not a company account"),
    ({"email": "ana@company.com.evil.com"}, "not a company account"),
    ({"email": "ana@evilcompany.com"}, "not a company account"),
    ({"email": "ana@gmail.com", "preferred_username": "ana@company.com"}, "not a company account"),
    ({"email": None}, "no e-mail"),
    ({"email_verified": False}, "not verified"),
    ({"exp": time.time() - 3600}, "expired"),
    ({"exp": None}, "not valid"),
    ({"aud": "another-app"}, "not valid"),
    ({"iss": "https://evil.example.com"}, "not valid"),
])
def test_other_accounts_and_tokens_are_rejected(tmp_path, claims, message):
    async def scenario(client, identity):
        return await whoami(client, identity.token(**{"email": "ana@company.com", **claims}))

    status, body = run(tmp_path, scenario)
    assert (status, body["auth"]) == (401, "sign_in") and message in body["error"]


def test_forged_tokens_are_rejected(tmp_path):
    async def scenario(client, identity):
        stranger = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        claims = {"iss": identity.issuer, "aud": CLIENT_ID, "exp": time.time() + 600, "email": "ana@company.com"}
        forged = [
            identity.token(key=stranger),
            identity.token(key_id="unknown", key=stranger),
            jwt.encode(claims, None, algorithm="none"),
            jwt.encode(claims, "guess" * 10, algorithm="HS256", headers={"kid": "key-1"}),
            "not-a-token",
            "",
        ]
        return [await whoami(client, token) for token in forged], identity.key_reads

    answers, key_reads = run(tmp_path, scenario)
    assert [(status, body["auth"]) for status, body in answers] == [(401, "sign_in")] * 6
    assert key_reads == 1, "made-up keys must not make the server hammer the identity service"


def test_new_signing_keys_are_picked_up(tmp_path, monkeypatch):
    monkeypatch.setattr("devfactory.signin.KEYS_RETRY_SECONDS", -1)

    async def scenario(client, identity):
        before = await whoami(client, identity.token())
        identity.add_key("key-2")
        return before[0], (await whoami(client, identity.token(key_id="key-2")))[0]

    assert run(tmp_path, scenario) == (200, 200)


def test_services_keep_using_the_api_token(tmp_path):
    async def scenario(client, identity):
        return await whoami(client, API_TOKEN)

    status, me = run(tmp_path, scenario)
    assert (status, me["user"], me["auth"]) == (200, "service", "service")


def test_each_developer_only_sees_their_own_jobs(tmp_path):
    async def scenario(client, identity):
        ana, luis, service = ({"Authorization": f"Bearer {t}"} for t in (
            identity.token(), identity.token("luis@company.com"), API_TOKEN))
        job = await (await client.post("/v1/jobs", json={"prompt": "add"}, headers=ana)).json()
        seen = [(await client.get(f"/v1/jobs/{job['id']}", headers=who)).status for who in (ana, luis, service)]
        listed = await (await client.get("/v1/jobs", headers=luis)).json()
        record = (tmp_path / "jobs" / job["id"] / "job.json").read_text(encoding="utf-8")
        return seen, listed["jobs"], record

    seen, listed, record = run(tmp_path, scenario)
    assert seen == [200, 404, 200] and listed == []
    assert json.loads(record)["user"] == "ana@company.com" and "Bearer" not in record and "eyJ" not in record


def test_an_unreachable_identity_service_is_not_a_wrong_sign_in(tmp_path):
    async def scenario():
        sign_in = SignInSettings(issuer="http://127.0.0.1:9", client_id=CLIENT_ID, email_domains=("company.com",))
        async with TestClient(TestServer(create_app(Settings(data_dir=tmp_path, sign_in=sign_in)))) as client:
            token = jwt.encode({}, rsa.generate_private_key(public_exponent=65537, key_size=2048), algorithm="RS256")
            return await whoami(client, token), (await client.get("/v1/info")).status, (await client.get("/healthz")).status

    (status, body), info, health = asyncio.run(scenario())
    assert (status, info, health) == (502, 502, 200) and "auth" not in body

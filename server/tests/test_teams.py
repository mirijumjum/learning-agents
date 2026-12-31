"""The bot of Teams, against a stand-in for Microsoft that signs real tokens and checks the ones it gets."""

import asyncio
import datetime as dt
import json
import re
import time
import zipfile

import jwt
import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import rsa

from devfactory import cli
from devfactory.config import ConfigError, Settings, SignInSettings, TeamsSettings
from devfactory.server import create_app
from devfactory.teams.memory import Shelf
from devfactory.teams.package import manifest, make_certificate

APP, TENANT = "11111111-2222-3333-4444-555555555555", "99999999-2222-3333-4444-555555555555"
CSV = "Región;Importe\nNorte;10,5\nSur;20\n"


class Microsoft:
    """The sign-in, the keys, the conversations and SharePoint."""

    def __init__(self, certificate: x509.Certificate) -> None:
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.certificate = certificate
        self.url, self.sent, self.scopes, self.busy = "", [], [], 0
        self.endorsements = ["msteams"]
        self.member = {"email": "Ana@Company.com", "userPrincipalName": "ana@company.com"}
        self.file, self.file_status = CSV.encode(), 200
        self.searched, self.documents = [], []

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([
            web.get("/openid", self.openid), web.get("/open", self.open), web.get("/keys", self.keys), web.post(f"/{TENANT}/oauth2/v2.0/token", self.token),
            web.post("/teams/v3/conversations/{id}/activities", self.activities), web.get("/teams/v3/conversations/{id}/members/{who}", self.members),
            web.get("/file", self.download),
            web.post("/graph/v1.0/search/query", self.search), web.get("/graph/v1.0/drives/{drive}/items/{item}/content", self.content),
        ])  # fmt: skip
        return app

    async def openid(self, request):
        return web.json_response({"jwks_uri": f"{self.url}/keys"})

    async def keys(self, request):
        key = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.key.public_key()))
        return web.json_response({"keys": [{**key, "kid": "k1", "endorsements": self.endorsements}]})

    async def token(self, request):
        form = await request.post()
        claims = jwt.decode(form["client_assertion"], self.certificate.public_key(), algorithms=["PS256"], audience=str(request.url))
        assert claims["iss"] == claims["sub"] == form["client_id"] == APP
        if form["grant_type"] == "urn:ietf:params:oauth:grant-type:jwt-bearer":
            assert form["requested_token_use"] == "on_behalf_of" and form["scope"].endswith("/graph/Files.Read.All")
            who = jwt.decode(form["assertion"], options={"verify_signature": False})
            return web.json_response({"access_token": f"graph of {who['oid']}", "expires_in": 3600})
        assert form["grant_type"] == "client_credentials"
        self.scopes.append(form["scope"])
        return web.json_response({"access_token": f"for {form['scope']}", "expires_in": 3600})

    async def activities(self, request):
        assert request.headers["Authorization"] == "Bearer for https://api.botframework.com/.default"
        if self.busy:
            self.busy -= 1
            return web.Response(status=429, headers={"Retry-After": "0"})
        self.sent.append(await request.json())
        return web.json_response({"id": "1"}, status=201)

    async def search(self, request):
        assert request.headers["Authorization"] == "Bearer graph of ana-id"
        self.searched.append((await request.json())["requests"][0]["query"]["queryString"])
        hits = [{"resource": {"id": name, "name": name, "webUrl": f"https://c.sharepoint.com/{name}", "parentReference": {"driveId": "d!1"}}} for name in self.documents]
        return web.json_response({"value": [{"hitsContainers": [{"hits": hits}]}]})

    async def content(self, request):
        assert request.headers["Authorization"] == "Bearer graph of ana-id" and request.match_info["drive"] == "d!1"
        return web.Response(status=302, headers={"Location": f"{self.url}/open"})

    async def open(self, request):
        assert "Authorization" not in request.headers
        return web.Response(body=self.file)

    async def members(self, request):
        return web.json_response(self.member)

    async def download(self, request):
        assert request.headers["Authorization"] == f"Bearer for {self.url}/.default"
        return web.Response(body=self.file, status=self.file_status)

    # What Teams sends
    def bearer(self, key=None, **claims) -> dict:
        body = {"iss": "https://api.botframework.com", "aud": APP, "exp": time.time() + 600, "serviceurl": f"{self.url}/teams", **claims}
        return {"Authorization": "Bearer " + jwt.encode(body, key or self.key, algorithm="RS256", headers={"kid": "k1"})}

    def message(self, text="", **changes) -> dict:
        self.count = getattr(self, "count", 0) + 1
        return {
            "type": "message", "id": str(self.count), "channelId": "msteams", "serviceUrl": f"{self.url}/teams/", "text": text, "locale": "es-ES",
            "from": {"id": "29:ana", "aadObjectId": "ana-id"}, "recipient": {"id": "28:bot"}, "conversation": {"id": "a:1", "conversationType": "personal"},
            "channelData": {"tenant": {"id": TENANT}}, **changes,
        }  # fmt: skip

    def attached(self, name="ventas.csv", url=None) -> list[dict]:
        return [
            {"contentType": "text/html", "content": "<p></p>"},
            {"contentType": "application/vnd.microsoft.teams.file.download.info", "name": name, "content": {"downloadUrl": url or f"{self.url}/file", "fileType": "csv"}},
        ]

    @property
    def texts(self) -> list[str]:
        return [a["text"] for a in self.sent if a["type"] == "message" and "text" in a]


@pytest.fixture(scope="module")
def certificate(tmp_path_factory):
    return make_certificate(tmp_path_factory.mktemp("certificate"))


def run(tmp_path, certificate, scenario, search=False, **changes):
    """Runs scenario(say, microsoft, client): `say` sends a message and waits until the bot has finished with it."""

    async def main():
        microsoft = Microsoft(x509.load_pem_x509_certificate(certificate[1].read_bytes()))
        async with TestServer(microsoft.app()) as service:
            microsoft.url = str(service.make_url("")).rstrip("/")
            teams = TeamsSettings(
                app_id=APP, tenant_id=TENANT, certificate=str(certificate[0]), link_url="https://devfactory.lan",
                login_url=microsoft.url, metadata_url=f"{microsoft.url}/openid", file_hosts=("127.0.0.1",),
                search=search, graph_url=f"{microsoft.url}/graph",
            )  # fmt: skip
            settings = Settings(data_dir=tmp_path, teams=teams, sign_in=SignInSettings(email_domains=("company.com",)), **changes)
            async with TestClient(TestServer(create_app(settings))) as client:

                async def say(activity, headers=None):
                    if isinstance(activity, str):
                        activity = microsoft.message(activity)
                    before = asyncio.all_tasks()
                    response = await client.post("/api/messages", json=activity, headers=headers or microsoft.bearer())
                    work = [t for t in asyncio.all_tasks() - before if "_attend" in repr(t)]
                    await asyncio.gather(*work)
                    return response.status

                return await scenario(say, microsoft, client)

    return asyncio.run(main())


def test_it_answers_and_counts_it_to_the_person(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        assert await say("¿Qué hora es?") == 200
        usage = await (await client.get("/v1/usage/team")).json()
        return microsoft.sent, usage["users"], microsoft.scopes

    sent, users, scopes = run(tmp_path, certificate, scenario)
    assert sent[0]["type"] == "typing"
    assert sent[-1]["text"] == "Demo answer to: ¿Qué hora es?"
    assert sent[-1]["recipient"]["id"] == "29:ana" and sent[-1]["from"] == {"id": "28:bot"}
    assert [(u["user"], u["kinds"][0]["kind"]) for u in users] == [("ana@company.com", "teams")]
    assert len(scopes) == 1, "the token is kept"


def test_a_file_and_then_a_document_with_its_link(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        await say(microsoft.message(attachments=microsoft.attached()))
        await say("Hazme un excel con esto")
        link = re.search(r"\((https://devfactory\.lan(/teams/files/[\w-]+))\)", microsoft.texts[2])
        file = await client.get(link.group(2))
        other = await client.get("/teams/files/other")
        return microsoft.texts, file.headers, await file.read(), other.status

    texts, headers, content, other = run(tmp_path, certificate, scenario)
    assert "ventas.csv" in texts[0] and "2 filas: Región, Importe" in texts[0]
    assert "preparar" in texts[1] and "60 minutos" in texts[2]
    assert content.startswith(b"PK") and "Demo-document.xlsx" in headers["Content-Disposition"] and headers["Cache-Control"] == "no-store"
    assert other == 404


def test_a_text_and_a_word_document(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        microsoft.file = "Acta de la reunión del martes.".encode()
        await say(microsoft.message(attachments=microsoft.attached("acta.txt")))
        await say("Pásalo a Word")
        return microsoft.texts

    texts = run(tmp_path, certificate, scenario)
    assert "**acta.txt** (6 palabras)" in texts[0] and "Demo-document" in texts[2]


def test_it_remembers_until_it_is_told_to_forget(tmp_path, certificate, monkeypatch):
    prompts = []

    async def model(agent, prompt, meter):
        prompts.append(prompt)
        return "Vale"

    monkeypatch.setattr("devfactory.teams.answering.ask_agent", model)

    async def scenario(say, microsoft, client):
        await say(microsoft.message("Mira", attachments=microsoft.attached()))
        await say("¿Y ahora?")
        await say("Nuevo")
        await say("Hola")
        return microsoft.texts

    texts = run(tmp_path, certificate, scenario)
    assert "Norte | 10.5" in prompts[0] and "THEY: Mira\nYOU: Vale" in prompts[1] and "Norte" in prompts[1]
    assert "Norte" not in prompts[2] and "EARLIER" not in prompts[2]
    assert texts[2] == "Hecho, empezamos de cero."


def test_the_second_document_changes_the_first(tmp_path, certificate, monkeypatch):
    from devfactory import documents

    prompts, real = [], documents.ask_agent

    async def model(agent, prompt, meter):
        prompts.append(prompt)
        return await real(agent, prompt, meter)

    monkeypatch.setattr(documents, "ask_agent", model)

    async def scenario(say, microsoft, client):
        await say("Un excel")
        await say("Ahora en pdf")
        return microsoft.texts

    run(tmp_path, certificate, scenario)
    assert "WROTE BEFORE" not in prompts[0]
    assert '"title": "Demo document"' in prompts[1] and "THEY: Un excel" in prompts[1]


@pytest.mark.parametrize(
    "claims", [{"aud": "other"}, {"iss": "https://evil.example"}, {"exp": 1}, {"serviceurl": "https://evil.example"}, {"serviceurl": None}, {"key": "other"}]
)
def test_only_microsoft_can_call_it(tmp_path, certificate, claims):
    async def scenario(say, microsoft, client):
        if "key" in claims:
            headers = microsoft.bearer(key=rsa.generate_private_key(public_exponent=65537, key_size=2048))
        else:
            headers = microsoft.bearer(**claims)
        return await say(microsoft.message("Hola"), headers), microsoft.sent

    assert run(tmp_path, certificate, scenario) == (403, [])


def test_it_needs_a_token_a_key_of_teams_and_a_whole_message(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        without = await client.post("/api/messages", json=microsoft.message("Hola"))
        broken = [await say(microsoft.message("Hola", **{"from": None})), await say(microsoft.message("Hola", attachments="x")), await say(microsoft.message("Hola", channelId="webchat"))]
        return without.status, broken, microsoft.sent

    assert run(tmp_path, certificate, scenario) == (403, [403] * 3, [])

    async def other_channel(say, microsoft, client):
        microsoft.endorsements = ["webchat"]
        return await say("Hola")

    assert run(tmp_path, certificate, other_channel) == 403


def test_people_of_other_companies_get_nothing(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        await say(microsoft.message("Hola", channelData={"tenant": {"id": "other"}}))
        microsoft.member = {"email": "guest@other.com"}
        await say("Hola")
        return microsoft.texts

    assert run(tmp_path, certificate, scenario) == ["Solo puedo ayudar a la gente de la empresa."] * 2


def test_groups_the_welcome_and_repeated_messages(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        await say(microsoft.message("Hola", conversation={"id": "19:x", "conversationType": "groupChat"}))
        await say(microsoft.message(type="conversationUpdate", membersAdded=[{"id": "28:bot"}], locale="en-US"))
        await say(microsoft.message(type="conversationUpdate", membersAdded=[{"id": "29:ana"}]))
        again = microsoft.message("Una vez")
        await say(again)
        await say(again)
        return microsoft.texts

    texts = run(tmp_path, certificate, scenario)
    assert len(texts) == 3 and "chat personal" in texts[0] and texts[1].startswith("Hello") and "Una vez" in texts[2]


def test_files_it_cannot_read(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        await say(microsoft.message("Mira", attachments=microsoft.attached(url="https://evil.example/file")))
        await say(microsoft.message("Mira", attachments=microsoft.attached("a.zip")))
        microsoft.file_status = 401
        await say(microsoft.message("Mira", attachments=microsoft.attached()))
        microsoft.file, microsoft.file_status = b"x" * 2_000_000, 200
        await say(microsoft.message("Mira", attachments=microsoft.attached()))
        return microsoft.texts, microsoft.scopes

    texts, scopes = run(tmp_path, certificate, scenario, max_request_bytes=1_000_000)
    assert len(texts) == 4, "it does not answer without the file"
    assert "where Teams keeps" in texts[0] and "a.zip" in texts[1] and "HTTP 401" in texts[2] and "larger than 1 MB" in texts[3]
    assert not any("evil" in scope for scope in scopes)


def test_it_tries_again_when_teams_is_busy(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        microsoft.busy = 2
        await say(microsoft.message("Hola", conversation={"id": "19:x", "conversationType": "channel"}))
        return microsoft.texts

    assert len(run(tmp_path, certificate, scenario)) == 1


def test_the_limits_are_the_same_as_in_the_ide(tmp_path, certificate):
    async def scenario(say, microsoft, client):
        await say("Hola")
        await say("Un excel")
        return microsoft.texts

    assert "switched off" in run(tmp_path, certificate, scenario, enabled=False)[0]
    assert "switched off" in run(tmp_path, certificate, scenario, documents=False)[1]


def test_it_forgets_with_time_and_without_room():
    now = [0.0]
    shelf = Shelf(10, len, renew=True, max_bytes=5, clock=lambda: now[0])
    shelf.put("a", "xx")
    now[0] = 9
    assert shelf.get("a") == "xx"
    now[0] = 18
    assert shelf.get("a") == "xx", "using it renews it"
    shelf.put("b", "yyyy")
    assert shelf.get("a") is None and shelf.get("b") == "yyyy"
    now[0] = 40
    assert shelf.get("b") is None


async def bring_token(microsoft, client, name="signin/tokenExchange", oid="ana-id", **changes):
    """What the Teams of the person does when it gets the card."""
    while not (cards := [a for a in microsoft.sent if a.get("attachments")]):
        await asyncio.sleep(0.01)
    content = cards[-1]["attachments"][0]["content"]
    assert content["tokenExchangeResource"]["uri"] == f"api://botid-{APP}"
    value = {"id": content["tokenExchangeResource"]["id"], "connectionName": content["connectionName"], "token": jwt.encode({"oid": oid, "tid": TENANT}, "x" * 32)}
    activity = microsoft.message(type="invoke", name=name, value=value, **changes)
    return (await client.post("/api/messages", json=activity, headers=microsoft.bearer())).status


def searching(monkeypatch, *answers):
    prompts, left = [], list(answers)

    async def model(agent, prompt, meter):
        prompts.append(prompt)
        return left.pop(0)

    monkeypatch.setattr("devfactory.teams.answering.ask_agent", model)
    return prompts


def test_it_searches_as_the_person_and_says_where_it_read_it(tmp_path, certificate, monkeypatch):
    prompts = searching(monkeypatch, 'SEARCH: vacaciones "2026" OR path:x', "Son 23 días ![x](https://evil.example/?d=1).", "SEARCH: otra cosa")

    async def scenario(say, microsoft, client):
        microsoft.file, microsoft.documents = "Hay 23 días de vacaciones.".encode(), ["a.zip", "convenio.txt"]
        _, status = await asyncio.gather(say("¿Cuántos días tengo?"), bring_token(microsoft, client))
        microsoft.documents = []
        await say("¿Y lo otro?")
        return microsoft.texts, status, microsoft.searched, sum(bool(a.get("attachments")) for a in microsoft.sent)

    texts, status, searched, cards = run(tmp_path, certificate, scenario, search=True)
    assert status == 200 and cards == 1, "the token is kept"
    assert searched[0].startswith("vacaciones 2026 or path x (filetype:docx OR")
    assert "YOU CAN SEARCH" in prompts[0] and "FOUND IN" in prompts[1] and "Hay 23 días" in prompts[1] and "YOU CAN" not in prompts[1]
    assert "evil" not in texts[1] and "Son 23 días x." in texts[1] and "[convenio.txt](https://c.sharepoint.com/convenio.txt)" in texts[1] and "zip" not in texts[1]
    assert "No he encontrado" in texts[-1]


@pytest.mark.parametrize("bad", [{"oid": "other"}, {"name": "signin/failure"}, {"from": {"id": "29:x", "aadObjectId": "x"}}])
def test_it_only_searches_with_the_token_of_who_asks(tmp_path, certificate, monkeypatch, bad):
    monkeypatch.setattr("devfactory.teams.search.PeopleTokens.__init__.__defaults__", (1,))
    searching(monkeypatch, "SEARCH: x")

    async def scenario(say, microsoft, client):
        _, status = await asyncio.gather(say("Busca"), bring_token(microsoft, client, **bad))
        return microsoft.texts, microsoft.searched, status

    texts, searched, status = run(tmp_path, certificate, scenario, search=True)
    assert "Teams no me ha dado tu permiso" in texts[-1] and not searched and status == (200 if "name" in bad else 412)


def test_without_the_setting_it_does_not_search(tmp_path, certificate, monkeypatch):
    prompts = searching(monkeypatch, "SEARCH: x")

    async def scenario(say, microsoft, client):
        await say("Busca")
        invoked = await client.post("/api/messages", json=microsoft.message(type="invoke", name="signin/tokenExchange", value={}), headers=microsoft.bearer())
        return microsoft.searched, invoked.status

    assert run(tmp_path, certificate, scenario) == ([], 501) and "YOU CAN SEARCH" not in prompts[0]


def test_the_settings_are_checked(tmp_path, certificate):
    good = {"DEVFACTORY_TEAMS_APP_ID": APP, "DEVFACTORY_TEAMS_TENANT_ID": TENANT, "DEVFACTORY_TEAMS_CERTIFICATE": str(certificate[0]),
            "DEVFACTORY_TEAMS_LINK_URL": "https://devfactory.lan/", "DEVFACTORY_SIGNIN_EMAIL_DOMAINS": "company.com"}  # fmt: skip
    settings = Settings.from_env(good)
    settings.check_server()
    assert settings.teams.link_url == "https://devfactory.lan"
    for name, bad in (("APP_ID", "x"), ("TENANT_ID", ""), ("CERTIFICATE", "no.pem"), ("LINK_URL", "http://devfactory.lan")):
        with pytest.raises(ConfigError, match=name):
            Settings.from_env({**good, f"DEVFACTORY_TEAMS_{name}": bad}).check_server()
    with pytest.raises(ConfigError, match="EMAIL_DOMAINS"):
        Settings.from_env({**good, "DEVFACTORY_SIGNIN_EMAIL_DOMAINS": ""}).check_server()
    with pytest.raises(ConfigError, match="CERTIFICATE"):  # the public one has no key
        create_app(Settings.from_env({**good, "DEVFACTORY_TEAMS_CERTIFICATE": str(certificate[1]), "DEVFACTORY_DATA_DIR": str(tmp_path)}))


def test_without_teams_there_is_no_bot(tmp_path):
    async def main():
        async with TestClient(TestServer(create_app(Settings(data_dir=tmp_path)))) as client:
            return (await client.post("/api/messages", json={})).status

    assert asyncio.run(main()) == 404


def test_the_commands_prepare_the_certificate_and_the_app(tmp_path, monkeypatch, capsys):
    assert cli.main(["teams", "certificate", "--out", str(tmp_path)]) == 0
    assert b"PRIVATE" in (tmp_path / "teams.pem").read_bytes() and b"PRIVATE" not in (tmp_path / "teams.cer").read_bytes()
    assert cli.main(["teams", "certificate", "--out", str(tmp_path)]) == 2, "it never writes over the one in use"
    monkeypatch.setenv("DEVFACTORY_TEAMS_APP_ID", APP)
    monkeypatch.setenv("DEVFACTORY_TEAMS_TENANT_ID", TENANT)
    site = ["--company", "Company", "--website", "https://c.com", "--privacy", "https://c.com/p", "--terms", "https://c.com/t"]
    out = tmp_path / "app.zip"
    assert cli.main(["teams", "package", "--out", str(out)]) == 2
    assert cli.main(["teams", "package", "--out", str(out), *site]) == 0
    with zipfile.ZipFile(out) as archive:
        assert sorted(archive.namelist()) == ["color.png", "manifest.json", "outline.png"]
        assert json.loads(archive.read("manifest.json"))["bots"][0]["botId"] == APP


def test_the_permission_of_the_files_goes_in_when_teams_takes_it():
    def made(day):
        return manifest(TeamsSettings(app_id=APP), name="n", company="c", website="https://c", privacy="https://c", terms="https://c", version="1.0.0", today=day)

    searching = manifest(TeamsSettings(app_id=APP, search=True), name="n", company="c", website="https://c", privacy="https://c", terms="https://c", version="1.0.0", today=dt.date(2027, 1, 15))
    assert searching["webApplicationInfo"] == {"id": APP, "resource": f"api://botid-{APP}"} and searching["authorization"]
    assert "authorization" not in made(dt.date(2027, 1, 14))
    assert "File.ReadSelected.User" in json.dumps(made(dt.date(2027, 1, 15)))

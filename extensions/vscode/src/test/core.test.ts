import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { SignInSession, SecretStore, sessionKey } from "../core/signInSession";
import { CompanySignIn, SignInTokens, SignInError, authorizeUrl, comesBack, pkceChallenge } from "../core/companySignIn";
import type { SignInInfo, Proposal } from "../core/models";
import { countChanges, diffLines, unifiedDiff } from "../core/lineDiff";
import { ProposalConversation } from "../core/proposal";
import { ApiError, ServerClient, checkServerUrl } from "../core/serverClient";
import { hash, isSensitive, matchLineEndings, mayHoldSecrets, newFileDiff, toFull, toRelative } from "../core/workspace";

const signInInfo = (port = 51789): SignInInfo => ({
  issuer: "https://login.company.com",
  authorize_url: "https://login.company.com/authorize",
  token_url: "https://login.company.com/token",
  client_id: "client-123",
  scopes: "openid email offline_access",
  redirect_uri: `http://127.0.0.1:${port}/callback`,
});

/** An ID token as the company would sign it (nobody here checks the signature). */
const idToken = (claims: object) => ["{}", JSON.stringify(claims), "signature"].map((part) => Buffer.from(part).toString("base64url")).join(".");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

class MemoryStore implements SecretStore {
  readonly values = new Map<string, string>();
  async get(key: string) {
    return this.values.get(key);
  }
  async store(key: string, value: string) {
    this.values.set(key, value);
  }
  async delete(key: string) {
    this.values.delete(key);
  }
}

describe("server address", () => {
  it("accepts https and loopback http only", () => {
    assert.equal(checkServerUrl("https://devfactory.lan").hostname, "devfactory.lan");
    assert.equal(checkServerUrl("http://localhost:8080").port, "8080");
    assert.equal(checkServerUrl("http://127.0.0.1:8080").hostname, "127.0.0.1");
    assert.throws(() => checkServerUrl("http://devfactory.lan"), /https/);
    assert.throws(() => checkServerUrl("ftp://x"), /https/);
    assert.throws(() => checkServerUrl("not a url"), /is not a valid address/);
  });
});

describe("server client", () => {
  it("retries once with a refreshed token after a 401", async () => {
    const asked: boolean[] = [];
    const sent: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent.push(String((init.headers as Record<string, string>).Authorization));
      return sent.length === 1 ? json({ error: "expired", auth: "sign_in" }, 401) : json({ answer: "hola", tokens: 3 });
    }) as typeof fetch;
    const client = new ServerClient("http://localhost:1", async (force) => {
      asked.push(force);
      return force ? "new" : "old";
    }, fetchImpl);
    const answer = await client.ask({ question: "q", files: [] });
    assert.equal(answer.answer, "hola");
    assert.deepEqual(asked, [false, true]);
    assert.deepEqual(sent, ["Bearer old", "Bearer new"]);
  });

  it("reports a second 401 as a sign-in request and other errors with the server message", async () => {
    const unauthorized = new ServerClient("http://localhost:1", async () => "t", (async () => json({ error: "Sign in", auth: "sign_in" }, 401)) as typeof fetch);
    await assert.rejects(unauthorized.whoami(), (e: ApiError) => e.status === 401 && e.needsSignIn);
    const limited = new ServerClient("http://localhost:1", async () => "t", (async () => json({ error: "The usage limit" }, 429)) as typeof fetch);
    await assert.rejects(limited.whoami(), (e: ApiError) => e.status === 429 && !e.needsSignIn && /usage limit/.test(e.message));
  });

  it("does not authenticate /v1/info and explains a missing server", async () => {
    let auth: unknown = "unset";
    const client = new ServerClient("http://localhost:1", async () => "t", (async (_u: string, init: RequestInit) => {
      auth = (init.headers as Record<string, string>).Authorization;
      return json({ name: "DevFactory", version: "1", auth: "user", enabled: true, kinds: [] });
    }) as typeof fetch);
    await client.info();
    assert.equal(auth, undefined);
    const down = new ServerClient("http://127.0.0.1:9", async () => undefined);
    await assert.rejects(down.info(), (e: ApiError) => e.status === 0 && /Cannot reach the DevFactory server/.test(e.message));
  });
});

describe("company sign-in", () => {
  it("computes the RFC 7636 PKCE challenge", () => {
    assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("builds the authorize URL", () => {
    const url = new URL(authorizeUrl(signInInfo(), "st", "ch"));
    assert.equal(url.searchParams.get("client_id"), "client-123");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("scope"), signInInfo().scopes);
    assert.match(url.search, /scope=openid%20email%20offline_access/);
  });

  it("takes the code from the loopback redirect, ignoring a wrong state", async () => {
    const port = 51000 + Math.floor(Math.random() * 900);
    let form: URLSearchParams | undefined;
    const exp = Math.floor(Date.now() / 1000) + 600;
    const token = idToken({ exp });
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      form = new URLSearchParams(String(init.body));
      return json({ access_token: "for another service", id_token: token, expires_in: 9999, refresh_token: "refresh" });
    }) as typeof fetch;
    const signIn = new CompanySignIn(signInInfo(port), fetchImpl);
    const statuses: number[] = [];
    const tokens = await signIn.signIn(async (url) => {
      const state = new URL(url).searchParams.get("state");
      statuses.push((await fetch(`http://127.0.0.1:${port}/callback?state=wrong&code=evil`)).status);
      statuses.push((await fetch(`http://127.0.0.1:${port}/other?state=${state}&code=x`)).status);
      statuses.push((await fetch(`http://127.0.0.1:${port}/callback?state=${state}&code=good`)).status);
    });
    assert.deepEqual(statuses, [400, 404, 200]);
    assert.equal(tokens.token, token);
    assert.equal(tokens.expiresAt, exp * 1000, "renewed by the token's own date");
    assert.equal(tokens.refreshToken, "refresh");
    assert.equal(form?.get("code"), "good");
    assert.equal(form?.get("grant_type"), "authorization_code");
    assert.equal(pkceChallenge(form!.get("code_verifier")!).length, 43);
  });

  it("reports a refusal without its body, and a browser that does not open", async () => {
    const port = 52000 + Math.floor(Math.random() * 900);
    const refusing = new CompanySignIn(signInInfo(port), (async () => new Response("secret echo", { status: 400 })) as typeof fetch);
    await assert.rejects(refusing.refresh("r"), (e: Error) => e instanceof SignInError && !e.message.includes("secret echo"));
    await assert.rejects(refusing.signIn(() => { throw new Error("no browser"); }), /Could not open the browser/);
    const opaque = new CompanySignIn(signInInfo(port), (async () => json({ access_token: "only this" })) as typeof fetch);
    await assert.rejects(opaque.refresh("r"), /openid/);
    // The port is free again: the listener was closed.
    await assert.rejects(refusing.signIn(() => { throw new Error("again"); }), /Could not open the browser/);
  });

  it("works with a code when the browser cannot come back", async () => {
    const replies = [json({ error: "authorization_pending" }, 400), json({ error: "slow_down" }, 400), json({ id_token: idToken({ exp: 4_000_000_000 }), refresh_token: "r" })];
    const sent: string[] = [];
    const device = { ...signInInfo(), device_url: "https://login.company.com/device" };
    const signIn = new CompanySignIn(device, (async (url: string, init: RequestInit) => {
      sent.push(`${url} ${String(init.body)}`);
      return url.endsWith("/device") ? json({ device_code: "secret", user_code: "AB-12", verification_uri: "https://login.company.com/code", interval: 1 }) : replies.shift()!;
    }) as typeof fetch);
    const shown: unknown[] = [];
    const tokens = await signIn.signInWithCode((code) => shown.push(code), undefined, 1);
    assert.deepEqual(shown, [{ code: "AB-12", url: "https://login.company.com/code" }]);
    assert.equal(tokens.refreshToken, "r");
    assert.equal(sent.length, 4);
    assert.match(sent[1], /device_code=secret/);
    const denied = new CompanySignIn(device, (async (url: string) => url.endsWith("/device") ? json({ device_code: "d", user_code: "u", verification_uri: "https://x/", interval: 1 }) : json({ error: "access_denied" }, 400)) as typeof fetch);
    await assert.rejects(denied.signInWithCode(() => undefined, undefined, 1), SignInError);
    const stop = new AbortController();
    const waiting = new CompanySignIn(device, (async () => json({ device_code: "d", user_code: "u", verification_uri: "https://x/", interval: 60 })) as typeof fetch).signInWithCode(() => stop.abort(), stop.signal);
    await assert.rejects(waiting, /cancelled/);
    const off = new CompanySignIn(device, (async () => json({ error: "unauthorized_client" }, 400)) as typeof fetch);
    await assert.rejects(off.signInWithCode(() => undefined), /does not let you/);
  });

  it("only comes back through the same port of this computer", () => {
    const redirect = signInInfo().redirect_uri;
    assert.ok(comesBack(redirect, "http://localhost:51789/callback"));
    assert.ok(!comesBack(redirect, "http://127.0.0.1:51790/callback"));
    assert.ok(!comesBack(redirect, "https://name-51789.app.github.dev/callback"));
  });

  it("refuses a missing client id and a redirect that is not loopback", async () => {
    await assert.rejects(new CompanySignIn({ ...signInInfo(), client_id: "" }).signIn(() => undefined), /DEVFACTORY_SIGNIN_CLIENT_ID/);
    await assert.rejects(new CompanySignIn({ ...signInInfo(), redirect_uri: "https://evil.example/cb" }).signIn(() => undefined), /redirect address/);
  });
});

describe("sign-in session", () => {
  class FakeSignIn {
    refreshes = 0;
    fail = false;
    async refresh(token: string): Promise<SignInTokens> {
      this.refreshes++;
      await new Promise((r) => setTimeout(r, 10));
      if (this.fail) {
        throw new SignInError("revoked");
      }
      return { token: `access-${this.refreshes}`, expiresAt: Date.now() + 3600_000, refreshToken: `${token}+` };
    }
    async signIn(): Promise<SignInTokens> {
      return { token: "first", expiresAt: Date.now() + 3600_000, refreshToken: "r0" };
    }
  }

  it("keeps the rotating refresh token in the store and renews only once at a time", async () => {
    const store = new MemoryStore();
    const key = sessionKey("https://login.company.com/");
    const fake = new FakeSignIn();
    const session = new SignInSession(store, key);
    await session.signIn(fake as unknown as CompanySignIn, () => undefined);
    assert.equal(await session.getToken(fake as unknown as CompanySignIn, false), "first");
    assert.equal(JSON.parse(store.values.get(key)!).refresh_token, "r0");

    const [a, b] = await Promise.all([
      session.getToken(fake as unknown as CompanySignIn, true),
      session.getToken(fake as unknown as CompanySignIn, false),
    ]);
    assert.equal(fake.refreshes, 1);
    assert.deepEqual([a, b], ["access-1", "access-1"]);
    assert.equal(JSON.parse(store.values.get(key)!).refresh_token, "r0+");

    // A new VS Code window: only the refresh token is stored, so the first call renews it.
    const reopened = new SignInSession(store, key);
    assert.equal(await reopened.isSignedIn(), true);
    assert.equal(await reopened.getToken(fake as unknown as CompanySignIn, false), "access-2");
  });

  it("stays signed in when the sign-in service cannot be reached for a moment", async () => {
    const store = new MemoryStore();
    const answers = [json({ id_token: "first", refresh_token: "r0", expires_in: 1 }), "offline", new Response("", { status: 503 }), json({ id_token: "second", expires_in: 3600 })];
    const service = new CompanySignIn(signInInfo(), (async () => {
      const answer = answers.shift()!;
      if (typeof answer === "string") {
        throw new Error(answer);
      }
      return answer;
    }) as typeof fetch);
    const session = new SignInSession(store, "k");
    await session.signIn({ signIn: () => service.refresh("code") } as unknown as CompanySignIn, () => undefined);
    await assert.rejects(session.getToken(service, false), /offline/);
    await assert.rejects(session.getToken(service, false), /503/);
    assert.equal(await session.getToken(service, false), "second");
  });

  it("signs out when the refresh token is refused, and forgets it without 'remember'", async () => {
    const store = new MemoryStore();
    const fake = new FakeSignIn();
    const session = new SignInSession(store, "k");
    await session.signIn(fake as unknown as CompanySignIn, () => undefined);
    fake.fail = true;
    assert.equal(await session.getToken(fake as unknown as CompanySignIn, true), undefined);
    assert.equal(store.values.size, 0);
    assert.equal(await session.isSignedIn(), false);

    const forgetful = new SignInSession(store, "k", false);
    await forgetful.signIn(fake as unknown as CompanySignIn, () => undefined);
    assert.equal(store.values.size, 0);
    assert.equal(await forgetful.getToken(fake as unknown as CompanySignIn, false), "first");
  });
});

describe("workspace rules", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devfactory-"));

  it("keeps proposed paths inside the project", () => {
    assert.equal(toFull(root, "src/a.cs"), path.join(root, "src", "a.cs"));
    for (const bad of ["../x", "/etc/passwd", "C:/x", "a/../../x", ".git/config", "src/.GIT/x", "", "a//b", "./a"]) {
      assert.throws(() => toFull(root, bad), Error, bad);
    }
    assert.equal(toRelative(root, path.join(root, "src", "a.cs")), "src/a.cs");
    assert.throws(() => toRelative(root, path.join(root, "..", "x")));
  });

  it("refuses paths through a link", (t) => {
    const target = fs.mkdtempSync(path.join(os.tmpdir(), "devfactory-target-"));
    try {
      fs.symlinkSync(target, path.join(root, "linked"), "junction");
    } catch {
      t.skip("no permission to create links here");
      return;
    }
    assert.throws(() => toFull(root, "linked/x.cs"), /link/);
  });

  it("flags sensitive files and files that may hold secrets", () => {
    for (const p of [".github/workflows/ci.yml", ".env.local", "config/appsettings.json", "NuGet.Config", "keys/server.pem", "package.json"]) {
      assert.ok(isSensitive(p), p);
    }
    assert.ok(!isSensitive("src/Program.cs"));
    for (const p of [".env", "deploy/client_secret.json", "id_rsa", "cert.pfx", "appsettings.Production.json"]) {
      assert.ok(mayHoldSecrets(p), p);
    }
    for (const p of ["src/Program.cs", "appsettings.json", ".github/workflows/ci.yml"]) {
      assert.ok(!mayHoldSecrets(p), p);
    }
  });

  it("keeps the file's line endings", () => {
    assert.equal(matchLineEndings("a\nb\n", "x\r\ny"), "a\r\nb\r\n");
    assert.equal(matchLineEndings("a\r\nb", "x\ny"), "a\nb");
    assert.equal(matchLineEndings("a\nb", undefined, "\r\n"), "a\r\nb");
    assert.equal(hash("a\r\nb"), hash("a\nb"));
  });
});

describe("line diff", () => {
  it("finds the changed lines", () => {
    const ops = diffLines("a\nb\nc\nd\n", "a\nB\nc\nd\ne\n");
    assert.deepEqual(countChanges(ops), { added: 2, removed: 1 });
    assert.deepEqual(countChanges(diffLines(undefined, "x\ny")), { added: 2, removed: 0 });
    assert.deepEqual(countChanges(diffLines("x\r\ny\r\n", "x\ny\n")), { added: 0, removed: 0 });
  });

  it("keeps small changes apart in long files, and never loses a line", () => {
    const rebuild = (ops: ReturnType<typeof diffLines>, skip: string) => ops.filter((o) => o.kind !== skip).map((o) => o.text);
    // Like code: most lines repeat (braces, blanks), some appear once.
    const long = Array.from({ length: 12_000 }, (_, i) => (i % 4 === 0 ? `int f${i}()` : ["", "{", "    return;", "}"][i % 4]));
    const edited = [...long];
    edited[4] = "int changed()";
    edited.splice(6000, 0, "// new", "// lines");
    edited.splice(11_000, 3);
    const ops = diffLines(long.join("\n"), edited.join("\n"));
    assert.deepEqual(countChanges(ops), { added: 3, removed: 4 });
    assert.deepEqual(rebuild(ops, "+"), long);
    assert.deepEqual(rebuild(ops, "-"), edited);
    // Moved around and rewritten: whatever the split, both texts come back whole.
    const shuffled = [...long.slice(5000), "x", ...long.slice(0, 5000).map((l, i) => (i % 7 ? l : `${l} //`))];
    const moved = diffLines(long.join("\n"), shuffled.join("\n"));
    assert.deepEqual(rebuild(moved, "+"), long);
    assert.deepEqual(rebuild(moved, "-"), shuffled);
  });

  it("writes unified diffs that git accepts", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "devfactory-git-"));
    const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    run("init", "-q");
    run("config", "core.autocrlf", "false");
    const before = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    const after = before.replace("line 3\n", "line three\n").replace("line 20\n", "").replace("line 38\n", "line 38\nnew line\n");
    fs.writeFileSync(path.join(repo, "f.txt"), before);
    fs.writeFileSync(path.join(repo, "p.diff"), unifiedDiff("f.txt", before, after) + newFileDiff("g.txt", "hello\nworld\n").replace("new file\n", "new file mode 100644\n"));
    run("apply", "--check", "p.diff");
    run("apply", "p.diff");
    assert.equal(fs.readFileSync(path.join(repo, "f.txt"), "utf8"), after);
    assert.equal(fs.readFileSync(path.join(repo, "g.txt"), "utf8"), "hello\nworld\n");
    assert.equal(unifiedDiff("f.txt", before, before), "");
  });
});

describe("proposal conversation", () => {
  const proposal = (summary: string, changes: Proposal["changes"]): Proposal => ({ summary, changes, tokens: 1 });

  it("builds refinements on the earlier proposal and measures against the baseline", () => {
    const conversation = new ProposalConversation("edit", [{ path: "a.cs", content: "one\n" }, { path: "b.cs", content: "two\n" }], undefined);
    conversation.accept("first", proposal("s1", [{ path: "a.cs", action: "modify", content: "ONE\n", diff: "" }]));
    assert.deepEqual(conversation.changes.map((c) => [c.path, c.action]), [["a.cs", "modify"]]);

    const request = conversation.request("second");
    assert.equal(request.files.find((f) => f.path === "a.cs")?.content, "ONE\n");
    assert.deepEqual(request.history, [{ instruction: "first", summary: "s1" }]);

    conversation.accept("second", proposal("s2", [
      { path: "b.cs", action: "delete", content: "", diff: "" },
      { path: "c.cs", action: "create", content: "three\n", diff: "" },
    ]));
    assert.deepEqual(conversation.changes.map((c) => [c.path, c.action]), [["a.cs", "modify"], ["b.cs", "delete"], ["c.cs", "create"]]);
  });

  it("takes back a round that was no good, and does not tell the model what it said", () => {
    const conversation = new ProposalConversation("edit", [{ path: "a.cs", content: "one\n" }, { path: "b.cs", content: "two\n" }], undefined);
    const change = (path: string, content: string, action: "modify" | "create" = "modify") => ({ path, action, content, diff: "" });
    conversation.accept("first", proposal("s1", [change("a.cs", "ONE\n")]));
    conversation.judge("s1", false);
    assert.deepEqual(conversation.request("x").history, [{ instruction: "first", summary: "" }]);
    conversation.judge("s1", true);
    conversation.accept("second", proposal("s2", [change("a.cs", "bad\n"), change("b.cs", "kept\n"), change("c.cs", "new\n", "create")]));
    conversation.markApplied(conversation.changes.find((c) => c.path === "b.cs")!);
    conversation.takeBack();
    const request = conversation.request("again");
    assert.deepEqual(request.history, [{ instruction: "first", summary: "s1" }]);
    assert.deepEqual(request.files.map((f) => [f.path, f.content]).sort(), [["a.cs", "ONE\n"], ["b.cs", "kept\n"]]);
    assert.deepEqual(conversation.changes.map((c) => [c.path, c.after, c.status]), [["a.cs", "ONE\n", "pending"]]);
  });

  it("detects conflicts, applies and discards", () => {
    const conversation = new ProposalConversation("fix", [{ path: "a.cs", content: "x\r\n" }], undefined);
    conversation.accept("go", proposal("s", [{ path: "a.cs", action: "modify", content: "y\n", diff: "" }]));
    const [change] = conversation.changes;
    assert.equal(change.conflicts("x\n"), false, "only line endings differ");
    assert.equal(change.conflicts("edited\n"), true);
    assert.equal(change.conflicts(undefined), true);
    assert.match(change.unifiedDiff(), /^-x$/m);

    conversation.discard(change);
    assert.equal(change.status, "discarded");
    assert.equal(conversation.request("again").files[0].content, "x\r\n");

    conversation.accept("again", proposal("s", [{ path: "a.cs", action: "modify", content: "z\n", diff: "" }]));
    conversation.markApplied(conversation.changes[0]);
    conversation.accept("more", proposal("s", []));
    assert.equal(conversation.changes.length, 0, "applied changes become the new baseline");
  });
});

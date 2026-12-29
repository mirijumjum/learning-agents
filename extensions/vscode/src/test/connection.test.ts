// What is wrong with the connection, what is half way in the project, the report of the agent and the notices of the system.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { DiagnosisStep, diagnose, troubleOf } from "../core/diagnosis";
import { t } from "../core/i18n";
import { countStatus, momentOf } from "../core/moment";
import { Pulse } from "../core/pulse";
import { reportOf } from "../core/report";
import { ApiError, ServerClient } from "../core/serverClient";
import { noticeCommand } from "../core/systemNotice";

const cases = <T>(name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "shared-tests", name), "utf8")) as T[];

type Answers = Record<string, [number, unknown]>;
const INFO = { name: "DevFactory", version: "9", mode: "local", auth: "token", enabled: true, kinds: [] };

/** Diagnoses a server that answers this. */
async function diagnosis(answers: Answers, signedIn = true): Promise<Record<string, string>> {
  const server = http.createServer((request, response) => {
    const [status, body] = answers[request.url!] ?? [404, "nothing here"];
    response.writeHead(status, { "Content-Type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    return states(await look(address, signedIn));
  } finally {
    server.close();
  }
}

const look = (address: string, signedIn = true, onSteps: (steps: DiagnosisStep[]) => void = () => undefined) =>
  diagnose({ address, client: () => new ServerClient(address, async () => "x", fetch, 5000), signedIn: async () => signedIn, onSteps });
const states = (steps: DiagnosisStep[]) => Object.fromEntries(steps.map((s) => [s.id, s.state]));

describe("what is wrong with the connection", () => {
  it("is known by the error of the system", () => {
    for (const { text, trouble } of cases<{ text: string; trouble: string }>("troubles.json")) {
      assert.equal(troubleOf(0, text), trouble, text);
    }
  });

  it("goes step by step until the model answers", async () => {
    const good: Answers = { "/v1/info": [200, INFO], "/v1/whoami": [200, { user: "ana" }], "/v1/assist/ask": [200, { answer: "OK", tokens: 3 }] };
    assert.deepEqual(await diagnosis(good), { address: "ok", server: "ok", certificate: "skip", session: "ok", model: "ok" });
    assert.deepEqual(await diagnosis({ ...good, "/v1/assist/ask": [502, { error: "down" }] }), { address: "ok", server: "ok", certificate: "skip", session: "ok", model: "fail" });
    assert.deepEqual(await diagnosis({ ...good, "/v1/whoami": [401, { error: "no" }] }), { address: "ok", server: "ok", certificate: "skip", session: "fail", model: "skip" });
    assert.equal((await diagnosis({ ...good, "/v1/info": [200, { ...INFO, enabled: false }] })).model, "fail");
    assert.equal((await diagnosis({ ...good, "/v1/info": [200, { ...INFO, sign_in: { issuer: "x" } }] }, false)).session, "fail");
  });

  it("knows a server that is not DevFactory, or that nobody listens", async () => {
    for (const info of [[200, "<html>"], [200, {}], [404, "no"], [503, "no"]] as Array<[number, unknown]>) {
      assert.deepEqual(await diagnosis({ "/v1/info": info }), { address: "ok", server: "fail", certificate: "skip", session: "skip", model: "skip" });
    }
    const free = http.createServer();
    await new Promise<void>((done) => free.listen(0, "127.0.0.1", done));
    const { port } = free.address() as AddressInfo;
    await new Promise((done) => free.close(done));
    const seen: string[] = [];
    const steps = await look(`http://127.0.0.1:${port}`, true, (now) => seen.push(now[1].state));
    assert.deepEqual([steps[1].state, seen], ["fail", ["skip", "running", "fail"]]);
    assert.match(steps[1].fix!, /no server listens/);
    assert.deepEqual(states(await look("http://devfactory.lan")).address, "fail");
  });
});

it("the server is lost when nobody is there, or when it fails twice", () => {
  const pulse = new Pulse();
  assert.equal(pulse.lost(undefined), false);
  assert.equal(pulse.lost(new ApiError(0, "refused")), true);
  assert.equal(pulse.lost(undefined), false, "it came back");
  assert.equal(pulse.lost(new ApiError(408, "slow")), false, "only slow once");
  assert.equal(pulse.lost(new ApiError(503, "down")), true);
  pulse.reset();
  assert.equal(pulse.lost(new ApiError(503, "down")), false);
});

it("one or several, as the number says", () => {
  for (const { text, args, result } of cases<{ text: string; args: Array<string | number>; result: string }>("plurals.json")) {
    assert.equal(t(text, ...args), result);
  }
});

it("counts what has no commit yet, and the conflicts", async () => {
  assert.equal(countStatus(" M a.ts\0R  new.ts\0old.ts\0?? c.ts\0"), 3);
  assert.equal(countStatus(""), 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devfactory-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.com", ...args], { cwd: root, stdio: "pipe" });
  try {
    assert.equal(await momentOf(root), undefined, "without Git");
    const write = (text: string) => fs.writeFileSync(path.join(root, "a.txt"), text);
    git("init", "-b", "main");
    write("one\n");
    git("add", ".");
    git("commit", "-m", "1");
    assert.equal(await momentOf(root), undefined, "nothing half way");
    git("checkout", "-b", "other");
    write("two\n");
    git("commit", "-am", "2");
    git("checkout", "main");
    write("three\n");
    git("commit", "-am", "3");
    assert.throws(() => git("merge", "other"));
    fs.writeFileSync(path.join(root, "b.txt"), "new\n");
    assert.deepEqual(await momentOf(root), { changes: 2, conflicts: 1 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it("the report of the agent says what was checked and what to look at", () => {
  const changes = [{ path: "src/auth.ts", before: "a\n", after: "b\n" }, { path: "src/x.ts", before: "a\n", after: "b\n" }, { path: "package.json", before: "{}", after: "{ }" }];
  const report = reportOf({ check: { command: "npm test", exitCode: 0, refused: false }, proof: { command: "npm test a", proven: false }, review: 1, changes, clashes: ["src/x.ts"], skipped: [] })!;
  assert.deepEqual(report.checks.map((c) => c.state), ["pass", "fail", "pass"]);
  assert.match(report.checks[2].text, /1 thing that/);
  assert.deepEqual(report.look, [{ path: "src/auth.ts", reason: "security" }, { path: "package.json", reason: "settings" }]);
  assert.equal(report.notes.length, 1);
  const none = { check: { command: undefined, exitCode: undefined, refused: false }, clashes: [], skipped: [] };
  assert.equal(reportOf({ ...none, changes: [] }), undefined);
  assert.deepEqual(reportOf({ ...none, review: "failed", changes })!.checks.map((c) => c.state), ["none", "none"]);
  const many = Array.from({ length: 10 }, (_, i) => ({ path: `src/auth${i}.ts`, before: "a", after: "b" }));
  const long = reportOf({ ...none, changes: many })!;
  assert.deepEqual([long.look.length, long.notes.length], [8, 1]);
});

it("the texts of a system notice are never part of the command", () => {
  const text = "'; Remove-Item x; $(y)";
  const windows = noticeCommand("win32", "Patogramer", text)!;
  assert.ok(!windows.args.join(" ").includes(text) && windows.env!.PATOGRAMER_TEXT === text);
  for (const platform of ["darwin", "linux"] as const) {
    assert.equal(noticeCommand(platform, "Patogramer", text)!.args.at(-1), text);
  }
  assert.equal(noticeCommand("aix", "Patogramer", text), undefined);
});

it("a model that is not there is said without waiting for it, and one that loads has more time", async () => {
  const good: Answers = { "/v1/whoami": [200, { user: "ana" }], "/v1/assist/ask": [200, { answer: "OK", tokens: 3 }] };
  assert.equal((await diagnosis({ ...good, "/v1/info": [200, { ...INFO, model_state: "down" }] })).model, "fail");
  assert.equal((await diagnosis({ ...good, "/v1/info": [200, { ...INFO, model_state: "missing" }] })).model, "fail");
  assert.equal((await diagnosis({ ...good, "/v1/info": [200, { ...INFO, model_state: "ok" }] })).model, "ok");

  const slow = http.createServer((request, response) => {
    const answer = request.url === "/v1/info" ? INFO : request.url === "/v1/whoami" ? { user: "ana" } : { answer: "OK", tokens: 1 };
    setTimeout(() => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer)), request.method === "POST" ? 900 : 0);
  });
  await new Promise<void>((done) => slow.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
  const client = (ms: number) => () => new ServerClient(address, async () => "x", fetch, ms);
  try {
    const steps = await diagnose({ address, client: client(500), patient: client(5000), signedIn: async () => true, onSteps: () => undefined });
    assert.equal(states(steps).model, "ok");
  } finally {
    slow.close();
  }
});

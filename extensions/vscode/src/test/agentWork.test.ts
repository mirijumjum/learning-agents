// What helps the agent in long and difficult work: old encodings, applications it starts, tests that prove a fix, several
// helpers at once, and what it remembers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { Memory, Work, remembered, runAgent } from "../core/agentLoop";
import { AgentTools } from "../core/agentTools";
import { Apps } from "../core/apps";
import { runAt } from "../core/checkpoints";
import { decode, encode } from "../core/encoding";
import { modelFor } from "../core/modelParts";
import type { AskResponse, ToolCall, ToolStep, ToolUse } from "../core/models";
import { Permissions } from "../core/permissions";
import type { SavedRun } from "../core/savedRuns";
import { partsOf, shareWork } from "../core/sharedWork";
import { Toolbox } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";

const made: string[] = [];
after(() => made.forEach((folder) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })));

function folder(): string {
  const created = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devf-work-")));
  made.push(created);
  return created;
}

function project(files: Record<string, string | Buffer>): string {
  const root = folder();
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
  return root;
}

const never = () => new AbortController().signal;
const node = (script: string) => `node ${script}`; // by its name: a whole path looks like a risk

async function workbench(root: string) {
  const copy = await WorkCopy.create(root, [], [], undefined, folder());
  const box = new Toolbox(copy.folder, { read: async (name) => copy.read(name), unsaved: () => [] });
  const permissions = new Permissions("auto", async () => ({ answer: "no" }), new Set<string>());
  const tools = new AgentTools(copy, box, permissions, { check: undefined, changed: false, proves: true, onPlan: () => undefined, onOutput: () => undefined });
  const run = async (name: string, args: Record<string, unknown> = {}) => (await box.run({ id: "1", name, arguments: args }, 8000, never())).text;
  return { copy, tools, run };
}

// --- Old encodings ----------------------------------------------------------------------------

test("a file in the old encoding of Windows is read, and saved in it", async () => {
  const every = Buffer.concat([Buffer.alloc(128, "x"), Buffer.from(Array.from({ length: 128 }, (_, i) => i + 128))]);
  const read = decode(every)!;
  assert.equal(read.old, true);
  assert.deepEqual(encode(read.text, true), every, "no byte is lost");
  assert.equal(decode(Buffer.from([53, 32, 0x80, 0xe1]))!.text, "5 €á");
  assert.equal(decode(Buffer.alloc(50, 0xe9)), undefined, "a binary file");
  assert.deepEqual(decode(Buffer.from("España")), { text: "España", old: false });
  assert.equal(decode(Buffer.from([65, 0, 66, 0])), undefined);

  const old = Buffer.from("// Informaci\xf3n\r\nprecio = 1;\r\n", "latin1");
  const root = project({ "old.cs": old, "new.cs": "// año\n" });
  const { copy, run } = await workbench(root);
  assert.match(await run("read_file", { path: "old.cs" }), /Información/);
  assert.match(await run("search_code", { query: "informaci" }), /old\.cs:1: \/\/ Información/);
  assert.match(await run("edit_file", { path: "old.cs", old_text: "precio = 1;", new_text: "precio = 2; // 5 € más" }), /Written/);
  assert.deepEqual(fs.readFileSync(path.join(copy.folder, "old.cs")), Buffer.from("// Informaci\xf3n\r\nprecio = 2; // 5 \x80 m\xe1s\r\n", "latin1"));
  assert.match(await run("edit_file", { path: "old.cs", old_text: "precio = 2;", new_text: "precio = 2; // ✓" }), /Windows-1252, where "✓" does not exist/);
  const { changes } = await copy.changes();
  assert.deepEqual(changes, [{ path: "old.cs", action: "modify", before: "// Información\nprecio = 1;\n", after: "// Información\nprecio = 2; // 5 € más\n" }]);
  copy.dispose();
});

// --- The copies of a copy ---------------------------------------------------------------------

test("a test proves a fix only if it fails without it and passes with it", async () => {
  const root = project({ "sum.js": "exports.sum = (a, b) => a - b;\n" });
  const { copy, tools, run } = await workbench(root);
  const command = node("test.js");
  await run("write_file", { path: "test.js", content: "if (require('./sum').sum(2, 0) !== 2) { console.log('BUG'); process.exit(1); }\n" });
  await run("write_file", { path: "sum.js", content: "exports.sum = (a, b) => a + b;\n" });
  assert.match(await run("prove_fix", { tests: ["test.js"], command }), /NOT PROVEN: the test also passes without/);
  assert.equal(tools.proof?.proven, false);
  await run("write_file", { path: "test.js", content: "if (require('./sum').sum(2, 1) !== 3) { console.log('BUG'); process.exit(1); }\n" });
  assert.equal(await tools.needsProof(), true);
  const proof = await run("prove_fix", { tests: ["test.js"], command });
  assert.match(proof, /fails without your fix and passes with it[^]*Without your changes[^]*exit code 1[^]*BUG[^]*With your changes[^]*exit code 0/);
  assert.equal(tools.proof?.proven, true);
  assert.equal(await tools.needsProof(), false);
  await run("write_file", { path: "sum.js", content: "exports.sum = () => 0;\n" });
  assert.equal(await tools.needsProof(), true);
  assert.match(await tools.proveAgain(8000, never()), /NOT PROVEN: the test still fails/);
  assert.match(await run("prove_fix", { tests: ["../x.js"], command }), /Error/);
  copy.dispose();
});

test("several helpers change different parts, each in its copy, and all of it is put together", async () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\n";
  const root = project({ "a.txt": "a\n", "shared.txt": lines, "gone.txt": "x\n", "same.txt": "one\n" });
  const { copy } = await workbench(root);
  copy.write("mine.txt", "what the agent did before\n");
  const seen: string[] = [];
  const report = await shareWork(copy, partsOf({ parts: [{ title: "First", task: "1", simple: true }, { title: "Second", task: "2" }, { title: "Broken", task: "3" }] }), async (part, own) => {
    seen.push(own.read("mine.txt")!);
    if (part.title === "First") {
      own.write("a.txt", "changed\n");
      own.write("shared.txt", lines.replace("line 1\n", "FIRST\n"));
      own.write("same.txt", "first\n");
      own.remove("gone.txt");
    } else if (part.title === "Second") {
      own.write("shared.txt", lines.replace("line 18\n", "SECOND\n"));
      own.write("new/b.txt", "b\n");
      own.write("same.txt", "second\n");
    } else {
      own.write("half.txt", "half\n");
      throw new Error("no more tokens");
    }
    return `${part.title} is done`;
  }, never());
  assert.deepEqual(seen, Array(3).fill("what the agent did before\n"));
  assert.equal(copy.read("a.txt"), "changed\n");
  assert.equal(copy.read("shared.txt"), lines.replace("line 1\n", "FIRST\n").replace("line 18\n", "SECOND\n"));
  assert.equal(copy.read("new/b.txt"), "b\n");
  assert.equal(copy.read("half.txt"), "half\n");
  assert.equal(copy.read("gone.txt"), undefined);
  assert.equal(copy.read("same.txt"), "first\n", "the second does not step on the first");
  assert.match(report, /## Second[^]*NOT included[^]*same\.txt[^]*## Broken\n\nIt stopped: no more tokens/);
  assert.equal(fs.readdirSync(path.dirname(copy.folder)).length, 1, "their copies are gone");
  assert.throws(() => partsOf({ parts: [{ title: "Only one", task: "x" }] }), /from 2 to 4/);
  copy.dispose();
});

// --- Applications -----------------------------------------------------------------------------

const freePort = () => new Promise<number>((resolve) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address() as net.AddressInfo;
    server.close(() => resolve(port));
  });
});

test("the agent starts an application, calls it, reads what it writes and stops it", async () => {
  const root = project({ "server.js": `
    const http = require("http");
    http.createServer((request, response) => {
      let body = "";
      request.on("data", (piece) => (body += piece)).on("end", () => {
        console.log("asked for " + request.url);
        response.writeHead(request.url === "/no" ? 404 : 200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ method: request.method, body, type: request.headers["content-type"] }));
      });
    }).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("ready"));` });
  const { copy, tools, run } = await workbench(root);
  const port = await freePort();
  assert.match(await run("call_app", { url: `http://localhost:${port}/` }), /only the applications you have started/);
  assert.match(await run("start_app", { command: node(`server.js ${port}`), reason: "try", port }), new RegExp(`app1 listens on port ${port}`));
  assert.match(await run("call_app", { url: `http://localhost:${port}/a?b=1`, method: "POST", body: '{"x":1}' }), /^200 OK[^]*"method":"POST","body":"{\\"x\\":1}","type":"application\/json"/);
  assert.match(await run("call_app", { url: `http://127.0.0.1:${port}/no` }), /^404 Not Found/);
  assert.match(await run("app_output"), /app1 is running[^]*asked for \/a\?b=1/);
  assert.match(await run("start_app", { command: node(`server.js ${port}`), reason: "again", port }), /already in use/);
  for (const url of ["http://example.com/", `http://localhost:${port + 1}/`, `http://example.com:${port}/`, "file:///etc/passwd"]) {
    assert.match(await run("call_app", { url }), /only the applications you have started/, url);
  }
  assert.match(await run("stop_app", { id: "app1" }), /stopped/);
  assert.match(await run("call_app", { url: `http://localhost:${port}/` }), /only the applications you have started/);
  assert.match(await run("start_app", { command: "git push", reason: "x" }), /Refused/);
  assert.match(await run("start_app", { command: node("-e \"console.log('broken'); process.exit(3)\""), reason: "x", port }), /ended by itself \(exit code 3\)[^]*broken/);

  await run("start_app", { command: node(`server.js ${port}`), reason: "left on", port });
  tools.dispose();
  await assert.doesNotReject(new Promise<void>((resolve, reject) => {
    const until = Date.now() + 10_000;
    const look = () => {
      const socket = net.connect(port, "127.0.0.1").once("error", () => resolve()).once("connect", () => {
        socket.destroy();
        return Date.now() > until ? reject(new Error("it is still on")) : setTimeout(look, 200);
      });
    };
    look();
  }), "nothing is left on when the task ends");
  copy.dispose();
});

test("an application that never listens is stopped, and one without a port just runs", async () => {
  const apps = new Apps(1200, 300);
  const cwd = folder();
  const port = await freePort();
  const waits = node("-e \"console.log('hello'); setInterval(() => 0, 1000)\"");
  assert.match(await apps.start(waits, port, cwd, process.env, never()), /did not listen[^]*hello/);
  assert.match(await apps.start(waits, undefined, cwd, process.env, never()), /app2 is running/);
  assert.match(await apps.stop(undefined), /app2 is stopped/);
  assert.throws(() => apps.output("app9"), /there is no app9/);
});

// --- What it remembers ------------------------------------------------------------------------

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: name, name, arguments: args });

function work(replies: Array<Partial<AskResponse>>, more: Partial<Work> = {}): { work: Work; sent: ToolUse[]; saved: Array<{ steps: number; memory?: Memory }> } {
  const sent: ToolUse[] = [];
  const saved: Array<{ steps: number; memory?: Memory }> = [];
  return {
    sent, saved,
    work: {
      send: async (use) => {
        sent.push(structuredClone(use));
        return { answer: "", tokens: 10, ...replies.shift() };
      },
      run: async (asked) => ({ text: `did ${asked.name} `.padEnd(300, ".") }),
      verify: async () => undefined,
      names: ["x"], limit: 1000, maxRounds: 20, maxTokens: 10_000, signal: never(), onTokens: () => undefined,
      onStep: async (steps, memory) => void saved.push({ steps: steps.length, memory }), ...more,
    },
  };
}

test("when the steps no longer fit, the first ones become a summary and none is lost", async () => {
  const summed: ToolStep[][] = [];
  const spent: number[] = [];
  const { work: job, sent, saved } = work([..."abcdefg"].map((name) => ({ calls: [call(name)] })), {
    summarize: async (steps) => {
      summed.push(structuredClone(steps));
      return { text: `summary ${summed.length}`, tokens: 5 };
    },
    onTokens: (tokens) => void spent.push(tokens),
  });
  const done = await runAgent(job);
  assert.ok(summed.length >= 2);
  assert.deepEqual(summed[0].map((s) => s.calls[0].name), ["a", "b", "c"]);
  assert.match(summed[0][0].results[0].text, /did a/);
  assert.equal(summed[1][0].results[0].text, "summary 1", "the second one starts from the first");
  const last = sent.at(-1)!.steps!;
  assert.equal(last[0].calls[0].name, "summary_of_your_work");
  assert.match(last.at(-1)!.results[0].text, /did g/);
  assert.equal(saved.at(-1)!.steps, 7, "all of them are kept, to go back to any");
  assert.equal(done.tokens, spent.reduce((a, b) => a + b, 0));

  const run = { steps: Array(7).fill(last.at(-1)), memory: { text: "summary", covers: 3 }, back: { points: [{ label: "", steps: 2, plan: [], files: [] }, { label: "", steps: 5, plan: [], files: [] }], texts: {} } } as unknown as SavedRun;
  assert.equal(runAt(run, 0)!.memory, undefined, "a summary of what came later is not known there");
  assert.equal(remembered(runAt(run, 1)!.steps, runAt(run, 1)!.memory).length, 3);
});

test("without a summary the oldest steps are cut down, as before", async () => {
  const { work: job, sent, saved } = work([..."abcdef"].map((name) => ({ calls: [call(name)] })), { summarize: async () => Promise.reject(new Error("no")) });
  await runAgent(job);
  assert.match(sent.at(-1)!.steps![0].results[0].text, /left out/);
  assert.equal(saved.at(-1)!.memory, undefined);
});

test("what the developer says while it works is read before the next step, also when it was finishing", async () => {
  const said = [undefined, "Leave that class", undefined, "One more thing", undefined];
  let checks = 0;
  const { work: job, sent } = work([{ calls: [call("a")] }, { calls: [call("b")] }, { answer: "Done." }, { answer: "Now yes." }], {
    limit: 50_000, news: () => said.shift(), verify: async () => void checks++,
  });
  assert.equal((await runAgent(job)).text, "Now yes.");
  assert.deepEqual(sent[1].steps!.map((s) => s.calls[0].name), ["a", "developer_says"]);
  assert.equal(sent[1].steps![1].results[0].text, "Leave that class");
  assert.deepEqual([sent[3].steps!.at(-1)!.text, sent[3].steps!.at(-1)!.results[0].text], ["Done.", "One more thing"]);
  assert.equal(checks, 1, "nothing is checked until it has really finished");
});

test("the tokens of the helpers count for the limit of the task", async () => {
  const { work: job } = work([{ calls: [call("a")] }, { calls: [call("b")] }], { maxTokens: 100, used: () => 150 });
  assert.equal((await runAgent(job)).stopped, "tokens");
});

test("each model does its part", () => {
  assert.deepEqual((["plan", "work", "review", "search", "simple"] as const).map((part) => modelFor(part, "strong")), ["strong", "strong", "strong", "fast", "fast"]);
  assert.deepEqual((["plan", "work", "review", "search", "simple"] as const).map((part) => modelFor(part, "fast")), ["strong", "fast", "strong", "fast", "fast"]);
});

test("the developer is asked for one thing at a time", async () => {
  let open = 0;
  let most = 0;
  const permissions = new Permissions("ask", async () => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 20));
    open--;
    return { answer: "always" };
  }, new Set<string>());
  const edit = { kind: "edit", key: "a", title: "", detail: "" } as const;
  assert.deepEqual(await Promise.all([permissions.refusal(edit), permissions.refusal(edit), permissions.refusal(edit)]), [undefined, undefined, undefined]);
  assert.equal(most, 1);
});

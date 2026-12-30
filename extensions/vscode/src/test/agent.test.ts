// The agent mode: its copy of the project, what it may do, its loop, and the MCP servers it connects to.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { AgentTools, AgentToolsOptions, PlanReply, PlanStep, applyTextEdits } from "../core/agentTools";
import { Work, makeRoom, runAgent } from "../core/agentLoop";
import { DemoClient } from "../core/demo";
import { McpServer, externalTools, isAllowed } from "../core/mcp";
import type { AskResponse, ToolCall, ToolStep, ToolUse } from "../core/models";
import { addProjectNote, readProjectNotes } from "../core/notes";
import { Answer, Autonomy, PermissionRequest, Permissions, riskOf, safeEnvironment } from "../core/permissions";
import { Toolbox } from "../core/toolbox";
import { WorkCopy, mergeChanges } from "../core/workCopy";

const made: string[] = [];
after(() => made.forEach((folder) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 })));

function folder(): string {
  const created = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devf-agent-")));
  made.push(created);
  return created;
}

function write(root: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
}

function project(files: Record<string, string>): string {
  const root = folder();
  write(root, files);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", "https://example.invalid/x.git");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
  return root;
}

const signal = () => new AbortController().signal;
const node = (script: string) => `"${process.execPath}" ${script}`;

async function workbench(root: string, { autonomy = "auto" as Autonomy, answers = [] as Answer[], check = undefined as string | undefined, approvePlan = undefined as AgentToolsOptions["approvePlan"], narrow = undefined as AgentToolsOptions["narrow"], proposed = [] as Array<{ path: string; content: string | undefined }> } = {}) {
  const copy = await WorkCopy.create(root, [], proposed, undefined, folder());
  const box = new Toolbox(copy.folder, { read: async (name) => copy.read(name), unsaved: () => [] });
  const asked: PermissionRequest[] = [];
  const remembered = new Set<string>();
  const permissions = new Permissions(autonomy, async (request) => {
    asked.push(request);
    return { answer: answers.shift() ?? "no" };
  }, remembered);
  const plans: PlanStep[][] = [];
  const outputs: Array<string | undefined> = [];
  const tools = new AgentTools(copy, box, permissions, {
    check, narrow, changed: proposed.length > 0, approvePlan, onPlan: (plan) => plans.push(plan), onOutput: (_, output) => outputs.push(output),
  });
  const run = async (name: string, args: Record<string, unknown> = {}) => (await box.run({ id: "1", name, arguments: args }, 5000, signal())).text;
  return { copy, box, tools, run, asked, plans, outputs, remembered };
}

// --- The copy ---------------------------------------------------------------------------------

test("the agent works in a copy: the project stays as it was, and what changed is known", async () => {
  const root = project({ "a.txt": "one\r\ntwo\r\n", "gone.txt": "x\n", "src/b.txt": "b\n", ".gitignore": "ignored/\n.env\nnode_modules/\n" });
  write(root, { "new.txt": "not committed\n", ".env": "KEY=1\n", "ignored/x.txt": "x", "node_modules/dep/index.js": "module.exports = 1;\n" });
  const copy = await WorkCopy.create(root, [{ path: "src/b.txt", content: "unsaved\n" }], [], undefined, folder());
  assert.equal(copy.read("new.txt"), "not committed\n");
  assert.equal(copy.read("src/b.txt"), "unsaved\n");
  assert.equal(fs.existsSync(path.join(copy.folder, ".env")), false);
  assert.equal(fs.existsSync(path.join(copy.folder, "ignored")), false);
  assert.deepEqual(copy.linked, ["node_modules"]);
  assert.equal(execFileSync("git", ["remote"], { cwd: copy.folder, encoding: "utf8" }), "");
  assert.deepEqual(await copy.changes(), { changes: [], documents: [], skipped: [] });

  copy.write("a.txt", "one\nTWO\n");
  assert.equal(copy.read("a.txt"), "one\r\nTWO\r\n"); // the line endings it had
  copy.write("made/c.txt", "c\n");
  copy.remove("gone.txt");
  fs.writeFileSync(path.join(copy.folder, "image.bin"), Buffer.from([0, 1, 2, 255]));
  const { changes, skipped } = await copy.changes();
  assert.deepEqual(changes.map((c) => [c.path, c.action]).sort(), [["a.txt", "modify"], ["gone.txt", "delete"], ["made/c.txt", "create"]]);
  assert.equal(changes.find((c) => c.path === "a.txt")!.after, "one\nTWO\n");
  assert.deepEqual(skipped, ["image.bin"]);
  assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "one\r\ntwo\r\n");

  copy.dispose();
  assert.equal(fs.existsSync(copy.folder), false);
  assert.ok(fs.existsSync(path.join(root, "node_modules/dep/index.js")), "the dependencies of the project are still there");
});

test("the packages of a monorepo are those of the copy", async () => {
  const root = project({ "package.json": "{}", "packages-src/own/index.js": "old\n", ".gitignore": "node_modules/\n" });
  write(root, { "node_modules/dep/index.js": "dep\n" });
  fs.symlinkSync(path.join(root, "packages-src/own"), path.join(root, "node_modules/own"), "junction");
  const copy = await WorkCopy.create(root, [], [], undefined, folder());
  copy.write("packages-src/own/index.js", "new\n");
  assert.equal(fs.readFileSync(path.join(copy.folder, "node_modules/own/index.js"), "utf8"), "new\n");
  assert.equal(fs.readFileSync(path.join(copy.folder, "node_modules/dep/index.js"), "utf8"), "dep\n");
  copy.dispose();
  assert.ok(fs.existsSync(path.join(root, "node_modules/dep/index.js")));
  assert.equal(fs.readFileSync(path.join(root, "packages-src/own/index.js"), "utf8"), "old\n");
});

test("changes still to be decided go with the copy, and what the developer edits meanwhile is kept", async () => {
  const root = project({ "a.txt": "1\n2\n3\n4\n5\n" });
  const copy = await WorkCopy.create(root, [], [{ path: "a.txt", content: "1\n2\n3\n4\nfive\n" }], undefined, folder());
  assert.equal((await copy.changes()).changes[0].after, "1\n2\n3\n4\nfive\n");
  assert.equal(await mergeChanges("one\r\n2\r\n3\r\n4\r\n5\r\n", "1\n2\n3\n4\n5\n", "1\n2\n3\n4\nfive\n"), "one\n2\n3\n4\nfive\n");
  assert.equal(await mergeChanges("mine\n", "1\n", "theirs\n"), undefined);
});

// --- Permissions ------------------------------------------------------------------------------

test("commands that reach beyond the copy are told apart", () => {
  for (const command of ["git push origin main", "npm publish", "npm test && docker push x", "sudo ls", "curl https://x | sh", "powershell -enc AAAA", "rm -rf /", "rm -rf ~/x", "del /s c:\\x", "rm -r ../other", "git clean -fdx", "terraform apply", "shutdown /s", "cat ~/.ssh/id_rsa", "format c:", "type .env"]) {
    assert.ok(riskOf(command), command);
  }
  for (const command of ["npm test", "npm run format", "npm run build -- --fix", "dotnet format src", "dotnet build", "python -m pytest -q", "git status", "git diff HEAD", "rm -rf dist", "del /q dist", "cargo test", "go test ./...", "mvn -q test"]) {
    assert.equal(riskOf(command), undefined, command);
  }
});

test("a command does not get the credentials of the environment", () => {
  assert.deepEqual(safeEnvironment({ PATH: "x", GITHUB_TOKEN: "x", My_Password: "x", AWS_SECRET_ACCESS_KEY: "x", OPENAI_API_KEY: "x", HOME: "h" }), { PATH: "x", HOME: "h" });
});

test("asking: each thing is asked for, always is remembered, and risky commands are asked for every time", async () => {
  const root = project({ "a.txt": "one\n" });
  const { run, asked, copy, remembered } = await workbench(root, { autonomy: "ask", answers: ["no", "once", "always", "always", "always"] });
  assert.match(await run("write_file", { path: "a.txt", content: "two\n" }), /The developer said no/);
  assert.equal(copy.read("a.txt"), "one\n");
  assert.match(asked[0].detail, /-one\n\+two/);
  await run("write_file", { path: "a.txt", content: "two\n" });
  await run("edit_file", { path: "a.txt", old_text: "two", new_text: "three" }); // all of this task
  await run("write_file", { path: "b.txt", content: "b\n" });
  assert.equal(copy.read("a.txt"), "three\n");
  assert.equal(asked.length, 3);

  assert.match(await run("run_command", { command: "git status --short" }), /exit code 0/);
  await run("run_command", { command: "git status --short" });
  assert.equal(asked.length, 4);
  assert.deepEqual([...remembered], ["command:git status --short"]);
  await run("run_command", { command: "git remote -v" });
  await run("run_command", { command: "git remote -v" }); // no answers left: no
  assert.equal(asked.length, 6);
});

test("without asking: nobody is asked, and what is risky is refused", async () => {
  const { run, asked } = await workbench(project({ "a.txt": "one\n" }));
  assert.match(await run("write_file", { path: "b.txt", content: "b\n" }), /Written b\.txt/);
  assert.match(await run("run_command", { command: "git push" }), /Refused/);
  assert.equal(asked.length, 0);
});

// --- The tools that act -----------------------------------------------------------------------

test("a change is exact, and stays within the project", async () => {
  const { run, copy, plans } = await workbench(project({ "a.txt": "x\ny\nx\n", ".env.example": "A=\n" }));
  assert.match(await run("edit_file", { path: "a.txt", old_text: "x", new_text: "z" }), /appears 2 times/);
  assert.match(await run("edit_file", { path: "a.txt", old_text: "nope", new_text: "z" }), /not in a\.txt/);
  await run("edit_file", { path: "a.txt", old_text: "y\nx", new_text: "$& and $1" }); // taken as it is
  assert.equal(copy.read("a.txt"), "x\n$& and $1\n");
  for (const file of ["../out.txt", ".git/config", ".patogramer/overview.md", ".env", "C:\\x.txt"]) {
    assert.match(await run("write_file", { path: file, content: "x" }), /Error|not allowed|cannot/i, file);
  }
  assert.match(await run("delete_file", { path: "a.txt" }), /Deleted/);
  assert.match(await run("read_file", { path: "a.txt" }), /there is no/i);
  await run("update_plan", { steps: [{ text: "one", status: "done" }, { text: "two", status: "odd" }, "bad"] });
  assert.deepEqual(plans, [[{ text: "one", status: "done" }, { text: "two", status: "pending" }]]);
});

test("the check is needed after a change, until it has run on it", async () => {
  const root = project({ "check.js": "process.exit(require('fs').readFileSync('a.txt', 'utf8').trim() === 'good' ? 0 : 3)\n", "a.txt": "good\n" });
  const { run, tools } = await workbench(root, { check: node("check.js") });
  assert.equal(await tools.needsCheck(), false);
  await run("write_file", { path: "a.txt", content: "bad\n" });
  assert.equal(await tools.needsCheck(), true);
  assert.match(await run("run_check"), /exit code 3/);
  assert.equal(await tools.needsCheck(), false);
  await run("write_file", { path: "a.txt", content: "good\n\n" });
  assert.match(await run("run_check"), /exit code 0/);
  assert.equal(tools.checked?.result.exitCode, 0);
});

test("the edits of a rename are applied where they say", () => {
  const at = (line: number, from: number, to: number) => ({ start: { line, character: from }, end: { line, character: to }, text: "new" });
  assert.equal(applyTextEdits("old = 1\r\nuse(old, old)\r\n", [at(0, 0, 3), at(1, 4, 7), at(1, 9, 12)]), "new = 1\r\nuse(new, new)\r\n");
});

// --- The loop ---------------------------------------------------------------------------------

function work(replies: Array<Partial<AskResponse>>, more: Partial<Work> = {}): { work: Work; sent: ToolUse[] } {
  const sent: ToolUse[] = [];
  return {
    sent,
    work: {
      send: async (use) => {
        sent.push(structuredClone(use));
        return { answer: "", tokens: 10, ...replies.shift() };
      },
      run: async (call) => ({ text: `did ${call.name}` }) as never,
      verify: async () => undefined,
      names: ["x"], limit: 1000, maxRounds: 10, maxTokens: 1000, signal: signal(), onTokens: () => undefined, onStep: async () => undefined, ...more,
    },
  };
}
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: name, name, arguments: args });

test("the agent goes on until it has finished and the check passes", async () => {
  const failures = [{ call: call("run_check"), text: "It failed" }, undefined];
  const { work: job, sent } = work([{ calls: [call("a"), call("b")] }, { answer: "Done." }, { calls: [call("fix")] }, { answer: "Now it is." }], { verify: async () => failures.shift() });
  assert.deepEqual(await runAgent(job), { text: "Now it is.", tokens: 40 });
  assert.deepEqual(sent[1].steps![0].results.map((r) => r.text), ["did a", "did b"]);
  assert.deepEqual(sent[2].steps![1], { text: "Done.", calls: [call("run_check")], results: [{ id: "run_check", text: "It failed" }] });
});

test("the agent stops at its limits of steps and tokens, with an answer", async () => {
  const always = () => Array.from({ length: 9 }, () => ({ answer: "so far", calls: [call("a")] }));
  const rounds = work(always(), { maxRounds: 2 });
  assert.equal((await runAgent(rounds.work)).stopped, "rounds");
  assert.deepEqual(rounds.sent.map((s) => s.last), [false, false, true]);
  assert.equal((await runAgent(work(always(), { maxTokens: 15 }).work)).stopped, "tokens");
});

test("the agent goes on from the steps of an earlier time, and tells each new one", async () => {
  const earlier: ToolStep[] = [{ text: "", calls: [call("a")], results: [{ id: "a", text: "did a" }] }];
  const told: number[] = [];
  const spent: number[] = [];
  const { work: job, sent } = work([{ calls: [call("b")] }, { answer: "Done." }], { steps: earlier, onStep: async (steps) => void told.push(steps.length), onTokens: (tokens) => void spent.push(tokens) });
  assert.equal((await runAgent(job)).text, "Done.");
  assert.deepEqual(sent.map((s) => s.steps?.length), [1, 2]);
  assert.deepEqual(told, [2]);
  assert.deepEqual(spent, [10, 10]);
  assert.equal(earlier.length, 1, "what was saved is not touched");
});

test("nothing is changed before the developer approves the plan, and they can correct it", async () => {
  const replies: PlanReply[] = [{ approved: false, comment: "Smaller" }, { approved: true, steps: ["Only this"] }];
  const { copy, run, plans } = await workbench(project({ "a.txt": "a\n" }), { approvePlan: async () => replies.shift()! });
  assert.match(await run("write_file", { path: "a.txt", content: "b\n" }), /Not yet/);
  assert.match(await run("run_command", { command: "echo hi" }), /Not yet/);
  assert.match(await run("propose_plan", { steps: ["One", "Two"] }), /another plan.*Smaller/s);
  assert.match(await run("write_file", { path: "a.txt", content: "b\n" }), /Not yet/);
  assert.match(await run("propose_plan", { steps: ["One"] }), /with changes[^]*1\. Only this/);
  assert.deepEqual(plans, [[{ text: "Only this", status: "pending" }]]);
  await run("write_file", { path: "a.txt", content: "b\n" });
  assert.equal(copy.read("a.txt"), "b\n");
  copy.dispose();
});

test("the output of a command is seen while it runs", async () => {
  const root = project({ "slow.js": "console.log('first'); setTimeout(() => console.log('last'), 900);" });
  const { copy, run, outputs } = await workbench(root, { check: node("slow.js") });
  assert.match(await run("run_check"), /last/);
  assert.equal(outputs[0], "");
  assert.ok(outputs.includes("first"), JSON.stringify(outputs));
  assert.equal(outputs.at(-1), undefined);
  copy.dispose();
});

test("a copy that starts with changes still has to pass the check", async () => {
  const { copy, tools } = await workbench(project({ "a.txt": "a\n" }), { check: "exit 0", proposed: [{ path: "a.txt", content: "b\n" }] });
  assert.equal(await tools.needsCheck(), true);
  copy.dispose();
});

test("old steps are cut down to make room, never the last one", () => {
  const step = (n: number): ToolStep => ({ text: "", calls: [call(`c${n}`, { content: "x".repeat(500), path: "p" })], results: [{ id: `c${n}`, text: "y".repeat(500) }] });
  const steps = [step(1), step(2), step(3)];
  makeRoom(steps, 2000);
  assert.match(steps[0].results[0].text, /left out/);
  assert.equal(steps[0].calls[0].arguments.path, "p");
  assert.equal(steps[2].results[0].text.length, 500);
});

test("the demo's agent plans, writes a file and runs a command", async () => {
  const client = new DemoClient(0);
  const request = { question: "x", files: [], environment: "", external: [] };
  const steps: ToolStep[] = [];
  const names: string[] = [];
  for (;;) {
    const reply = await client.agentStream({ ...request, steps }, () => undefined);
    if (!reply.calls) {
      assert.match(reply.answer, /Demo mode/);
      break;
    }
    names.push(...reply.calls.map((c) => c.name));
    steps.push({ text: "", calls: reply.calls, results: reply.calls.map((c) => ({ id: c.id, text: "ok" })) });
  }
  assert.deepEqual(names.filter((n) => n !== "update_plan"), ["list_files", "write_file", "run_command"]);
});

// --- Notes and MCP ----------------------------------------------------------------------------

test("the notes of the project are added once each", () => {
  const root = folder();
  assert.equal(readProjectNotes(root), "");
  addProjectNote(root, "Tests use\nxUnit");
  addProjectNote(root, "Tests use xUnit");
  addProjectNote(root, "Another");
  assert.match(readProjectNotes(root), /^# .*\n\n- Tests use xUnit\n- Another$/);
});

test("only the MCP servers the company allows are used", () => {
  const npx = { command: "npx", args: ["-y", "@acme/issues"] };
  assert.equal(isAllowed(npx, []), false);
  assert.equal(isAllowed(npx, ["npx -y @acme/issues"]), true);
  assert.equal(isAllowed(npx, ["npx -y @acme/iss"]), false);
  assert.equal(isAllowed(npx, ["*"]), true);
  assert.equal(isAllowed({ url: "https://mcp.acme.com/v1" }, ["https://mcp.acme.com"]), true);
  assert.equal(isAllowed({ url: "https://mcp.acme.com.evil.org/" }, ["https://mcp.acme.com"]), false);
});

const ANSWERS = `
const answer = (m) => {
  if (m.method === "initialize") return { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "x", version: "1" } };
  if (m.method === "tools/list") return m.params.cursor ? { tools: [{ name: "two", inputSchema: { type: "object" } }] } : { tools: [{ name: "say it", description: "Says it", inputSchema: { type: "object", properties: { text: { type: "string" } } } }], nextCursor: "2" };
  return { content: [{ type: "text", text: "said " + m.params.arguments.text + " " + (process.env.MCP_VALUE || "") }], isError: m.params.name === "two" };
};`;

async function useServer(server: McpServer, said: RegExp): Promise<void> {
  try {
    const tools = externalTools([server]);
    assert.deepEqual([...tools.keys()], ["my__say_it", "my__two"]);
    assert.match(await server.call(tools.get("my__say_it")!.tool, { text: "hi" }), said);
    assert.match(await server.call("two", { text: "hi" }), /^Error: said hi/);
  } finally {
    server.close();
  }
}

test("a program that speaks MCP can be used", async () => {
  const root = folder();
  write(root, { "server with space.js": `${ANSWERS}
let buffer = "";
console.log("not a message");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let i; (i = buffer.indexOf("\\n")) >= 0; buffer = buffer.slice(i + 1)) {
    const m = JSON.parse(buffer.slice(0, i));
    if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: answer(m) }) + "\\n");
  }
});` });
  process.env.PATO_TEST = "secret";
  await useServer(await McpServer.connect("my", { command: process.execPath, args: [path.join(root, "server with space.js")], env: { MCP_VALUE: "${env:PATO_TEST}" } }), /^said hi secret$/);
  write(root, { "bad.js": "console.error('it broke'); process.exit(2);" });
  await assert.rejects(McpServer.connect("bad", { command: process.execPath, args: [path.join(root, "bad.js")] }), /it broke/);
});

test("a service that speaks MCP can be used, with JSON or events", async () => {
  const answer = new Function(`${ANSWERS} return answer;`.replace("process.env.MCP_VALUE", "''"))() as (m: unknown) => unknown;
  const sessions = new Set<unknown>();
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    const message = JSON.parse(body) as { id?: number; method: string };
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    if (message.method !== "initialize") {
      sessions.add(request.headers["mcp-session-id"]);
    }
    const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: answer(message) });
    if (message.method === "tools/call") {
      response.writeHead(200, { "Content-Type": "text/event-stream" }).end(`data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\nevent: message\r\ndata: ${reply}\r\n\r\n`);
    } else {
      response.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s1" }).end(reply);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await useServer(await McpServer.connect("my", { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` }), /^said hi/);
    assert.deepEqual([...sessions], ["s1"]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("the related tests run while it works, and the whole check when it finishes", async () => {
  const root = project({ "a.txt": "1\n", "related.js": "process.exit(require('fs').readFileSync('a.txt', 'utf8') === '2\\n' ? 0 : 3);\n" });
  const whole = node('-e "console.log(\'everything\')"');
  const asked: string[][] = [];
  const { copy, tools, run, asked: permissions } = await workbench(root, { autonomy: "ask", answers: ["always"], check: whole, narrow: async (changed) => (asked.push(changed), node("related.js")) });
  copy.write("a.txt", "3\n");
  assert.match(await run("run_check"), /^Only the tests of what you changed ran\.[^]*exit code 3/);
  copy.write("a.txt", "2\n");
  const passed = await run("run_check");
  assert.match(passed, /by themselves when you finish/);
  assert.doesNotMatch(passed, /everything/);
  assert.deepEqual(asked, [["a.txt"], ["a.txt"]]);
  assert.equal(permissions.length, 1, "it is the same permission");
  assert.equal(await tools.needsCheck(), true, "all of them are still to run");
  assert.match(await run("run_check"), /everything/, "asked again with nothing changed");
  copy.write("a.txt", "4\n");
  tools.finishing = true;
  assert.match(await run("run_check"), /everything/);
  assert.equal(await tools.needsCheck(), false);
});

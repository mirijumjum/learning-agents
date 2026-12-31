// The tools that run some tests, look at a page in a browser and read the tables of a database.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { describe, test } from "node:test";
import { runAgent } from "../core/agentLoop";
import { AgentTools } from "../core/agentTools";
import { findBrowser, lookAtPage } from "../core/browser";
import { readSchema } from "../core/databaseSchema";
import type { ToolStep } from "../core/models";
import { Permissions, type PermissionRequest } from "../core/permissions";
import { Toolbox } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";

const signal = () => new AbortController().signal;
const node = (script: string) => `"${process.execPath}" ${script}`;

async function inFolder(files: Record<string, string>, work: (folder: string) => Promise<void>): Promise<void> {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devf-new-")));
  try {
    Object.entries(files).forEach(([name, content]) => fs.writeFileSync(path.join(folder, name), content));
    await work(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

test("only some tests run, with the permission of the check, and they do not stand for it", () => inFolder({ "a.test.js": "", "fail.js": "console.log('--- FAIL: TestAdd (0.00s)'); process.exit(1);" }, async (root) => {
  const copies = fs.mkdtempSync(path.join(os.tmpdir(), "devf-new-copy-"));
  const copy = await WorkCopy.create(root, [], [], undefined, copies);
  const box = new Toolbox(copy.folder, { read: async (name) => copy.read(name), unsaved: () => [] });
  const asked: PermissionRequest[] = [];
  const permissions = new Permissions("ask", async (request) => (asked.push(request), { answer: "always" }), new Set<string>());
  const wanted: unknown[] = [];
  const tools = new AgentTools(copy, box, permissions, {
    check: "the check", changed: true, onPlan: () => undefined, onOutput: () => undefined,
    only: (files, name) => (wanted.push([files, name]), name === "unknown" ? undefined : node("fail.js")),
  });
  const run = async (args: Record<string, unknown>) => (await box.run({ id: "1", name: "run_tests", arguments: args }, 5000, signal())).text;
  assert.match(await run({ files: ["A.test.js"], name: "TestAdd" }), /It failed \(exit code 1\)\.\nTests that fail:\n- TestAdd\nOutput:/);
  assert.deepEqual(wanted, [[["a.test.js"], "TestAdd"]]);
  await run({ name: "TestAdd" });
  assert.deepEqual(asked.map((r) => r.key), ["the check"]);
  assert.match(await run({ name: "unknown" }), /not known how/);
  assert.match(await run({}), /"files" or "name" is needed/);
  assert.match(await run({ files: ["none.js"] }), /there is no file/);
  assert.equal(await tools.needsCheck(), true);
  tools.dispose();
  fs.rmSync(copies, { recursive: true, force: true, maxRetries: 5 });
}));

test("only the latest screenshot goes to the model", async () => {
  const seen: Array<Array<string | undefined>> = [];
  const asked = [["a"], ["b", "c"], []];
  const steps: ToolStep[] = [];
  await runAgent({
    send: async (use) => {
      seen.push(use.steps!.flatMap((step) => step.results.map((r) => r.image)));
      return { answer: "", tokens: 1, calls: asked.shift()!.map((id) => ({ id, name: "look_at_page", arguments: { url: id } })) };
    },
    run: async (call) => ({ text: call.id, image: call.id === "c" ? undefined : `image of ${call.id}` }),
    verify: async () => undefined, names: [], limit: 10_000, maxRounds: 5, maxTokens: 100, signal: signal(), onStep: async (all) => void steps.splice(0, steps.length, ...all), onTokens: () => undefined,
  });
  assert.deepEqual(seen, [[], ["image of a"], [undefined, "image of b", undefined]]);
});

test("the schema comes from the developer's command, that may fail or take too long", () => inFolder({ "ok.js": "console.log('CREATE TABLE a (id int);')", "bad.js": "console.log('password=x'); process.exit(3)", "slow.js": "setInterval(() => 0, 1000)" }, async (root) => {
  assert.match(await readSchema(node("ok.js"), root, signal()), /CREATE TABLE a/);
  await assert.rejects(readSchema(node("bad.js"), root, signal()), (error: Error) => /exit code 3/.test(error.message) && !/password/.test(error.message));
  await assert.rejects(readSchema(node("slow.js"), root, signal(), 500), /did not end/);
}));

test("it finds the browsers of each system", () => {
  assert.equal(findBrowser("win32", { ProgramFiles: "C:\\P" }, (f) => f.endsWith("chrome.exe")), "C:\\P\\Google\\Chrome\\Application\\chrome.exe");
  assert.equal(findBrowser("linux", { PATH: "/bin:/usr/bin" }, (f) => f === "/usr/bin/chromium"), "/usr/bin/chromium");
  assert.equal(findBrowser("darwin", {}, () => false), undefined);
});

describe("a page in a real browser", { skip: !findBrowser() && "there is no browser" }, () => {
  const pages: Record<string, string> = {
    "/": "<title>Shop</title><body><p id=a>wait</p><img src=/missing.png><script>setTimeout(() => { document.getElementById('a').textContent = 'ready ' + innerWidth; console.error('oh', {a: 1}); alert('x'); boom(); }, 200)</script>",
    "/away": "<script>location.href = 'http://127.0.0.1:PORT2/'</script>",
  };
  const serve = async (work: (url: string, other: string) => Promise<void>) => {
    const servers = [0, 1].map(() => http.createServer((request, response) => {
      const page = pages[request.url!];
      response.writeHead(page ? 200 : 404, { "Content-Type": "text/html" }).end(page?.replace("PORT2", String((servers[1].address() as AddressInfo).port)));
    }));
    for (const server of servers) {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    }
    const [url, other] = servers.map((s) => `http://localhost:${(s.address() as AddressInfo).port}`);
    try {
      await work(url, other);
    } finally {
      servers.forEach((server) => (server.closeAllConnections(), server.close()));
    }
  };

  test("gives what it shows after its scripts, what failed and a screenshot", () => serve(async (url) => {
    const look = await lookAtPage({ url: `${url}/`, phone: true, screenshot: true, mine: (u) => u.startsWith(url) }, 5000, signal());
    assert.match(look.text, /\(200\)\nTitle: Shop\nIts screenshot/);
    assert.match(look.text, /- error: oh /);
    assert.match(look.text, /- error: ReferenceError: boom is not defined/);
    assert.match(look.text, /- request: 404 .*missing\.png/);
    assert.match(look.text, /Text:\nready \d+/);
    assert.equal(Buffer.from(look.image!, "base64").subarray(0, 2).toString("hex"), "ffd8");
  }));

  test("does not read a page that is not of the agent, and can be stopped", () => serve(async (url, other) => {
    const look = await lookAtPage({ url: `${url}/away`, phone: false, screenshot: true, mine: (u) => u.startsWith(url) }, 5000, signal());
    assert.match(look.text, /^The page went to another place, http:\/\/127\.0\.0\.1:\d+\//);
    assert.ok(!look.image && other);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    await assert.rejects(lookAtPage({ url: `${url}/`, phone: false, screenshot: false, mine: () => true }, 5000, stop.signal));
  }));
});

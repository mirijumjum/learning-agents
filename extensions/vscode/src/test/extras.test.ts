import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { runCheck, stripAnsi, tail } from "../core/check";
import { StateSender } from "../core/stateChanges";
import type { Entry } from "../core/history";
import { againText, checkFailedText, conversationText, identifiers, importedFiles, problemsText, withContext } from "../core/context";
import { DemoClient } from "../core/demo";
import { COMMIT_PROMPT, DIFF_FILE, PR_PROMPT, cleanAnswer, demoCommitMessage, diffStats } from "../core/gitText";
import { ApiError, ServerClient } from "../core/serverClient";

const temps: string[] = [];
function folder(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-"));
  temps.push(root);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}
afterEach(() => {
  while (temps.length) {
    fs.rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

const DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,2 +1,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
  "diff --git a/README.md b/README.md",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -1 +1 @@",
  "-old",
  "+new",
].join("\n");

it("the panel gets only what changes", () => {
  const sender = new StateSender();
  assert.deepEqual(sender.changes({ error: "no", tab: "chat", history: [] }), { state: { error: "no", tab: "chat", history: [] }, gone: [], from: 0 });
  assert.deepEqual(sender.changes({ error: undefined, tab: "chat", history: ["a", "b"] }), { state: { history: ["a", "b"] }, gone: ["error"], from: 0 });
  assert.deepEqual(sender.changes({ tab: "chat", history: ["a", "bc"] }), { state: { history: ["bc"] }, gone: [], from: 1 });
  assert.deepEqual(sender.changes({ tab: "chat", history: ["a", "bc"] }), { state: {}, gone: [], from: 2 });
  assert.deepEqual(sender.changes({ tab: "chat", history: ["a"] }), { state: { history: [] }, gone: [], from: 1 });
  sender.reset();
  assert.deepEqual(sender.changes({ tab: "chat", history: ["a"] }), { state: { tab: "chat", history: ["a"] }, gone: [], from: 0 });
});

describe("project check", () => {
  it("runs the command and keeps the end of its output without colors", async () => {
    const root = folder({ "fail.js": "console.log('\\u001b[31mred\\u001b[0m line'); console.error('boom'); process.exit(3);" });
    const result = await runCheck("node fail.js", root);
    assert.equal(result.exitCode, 3);
    assert.match(result.output, /red line/);
    assert.match(result.output, /boom/);
    assert.doesNotMatch(result.output, /\u001b/);
    assert.equal((await runCheck("node -e \"process.exit(0)\"", root)).exitCode, 0);
  });

  it("strips terminal codes and cuts long output at a line", () => {
    assert.equal(stripAnsi("\u001b]633;A\u0007\u001b[1;32mok\u001b[0m\r\n"), "ok\r\n");
    const long = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    const cut = tail(long, 50);
    assert.ok(cut.startsWith("…\nline "));
    assert.ok(cut.endsWith("line 99"));
  });
});

describe("extra context", () => {
  it("does not send the answers that were no good, only why", () => {
    const base = { id: "x", time: "2026-01-01T00:00:00Z" };
    const chat: Entry[] = [
      { ...base, role: "user", mode: "ask", text: "What does Add do?", files: [] },
      { ...base, role: "assistant", kind: "answer", text: "It cooks.", rating: false },
      { ...base, role: "user", mode: "agent", text: "Fix it", files: [] },
      { ...base, role: "assistant", kind: "agent", text: "Done.", looked: [], plan: [] },
      { ...base, role: "assistant", kind: "proposal", summary: "Nothing.", conversation: 1, round: 1, files: [], rating: false },
      { ...base, role: "user", mode: "ask", text: "And now?", files: [] },
      { ...base, role: "assistant", kind: "answer", text: "It adds.", rating: true },
    ];
    assert.match(conversationText(chat, 19_000), /:\n\nDeveloper: What does Add do\?\n\nDeveloper: Fix it\n\nDeveloper: And now\?\n\nYou: It adds\.$/);
    assert.match(againText("same", " use + "), /no good\. It changed nothing.*In their words: use \+$/);
    assert.match(againText("", ""), /no good\.$/);
  });

  it("sends what was said before, the newest that fits", () => {
    const base = { id: "x", time: "2026-01-01T00:00:00Z" };
    const chat: Entry[] = [
      { ...base, role: "user", mode: "ask", text: "What does Add do?", files: [] },
      { ...base, role: "assistant", kind: "answer", text: "It subtracts." },
      { ...base, role: "user", mode: "edit", text: "Make it add", files: [] },
      { ...base, role: "assistant", kind: "proposal", summary: "Add adds.", conversation: 1, round: 1, files: [{ path: "Calc.cs", action: "modify", added: 1, removed: 1 }] },
      { ...base, role: "user", mode: "commit", text: "Write the commit message", files: [] },
      { ...base, role: "assistant", kind: "answer", text: "Fix Add" },
      { ...base, role: "assistant", kind: "error", text: "boom" },
    ];
    const all = conversationText(chat, 19_000);
    assert.match(all, /^Earlier in this conversation[^]*Developer: What does Add do\?\n\nYou: It subtracts\.\n\nDeveloper: Make it add\n\nYou proposed changes to Calc\.cs: Add adds\.$/);
    assert.match(conversationText(chat, 19_000, true), /You: It subtracts\.$/);
    assert.equal(conversationText([], 19_000), "");
    assert.equal(conversationText(chat, 50), "", "no room, nothing sent");
    const long: Entry[] = Array.from({ length: 30 }, (_, i) => ({ ...base, role: "user", mode: "ask", text: `${i} ${"x".repeat(5000)}`, files: [] }));
    const cut = conversationText(long, 19_000);
    assert.ok(cut.length <= 10_000 && cut.includes("Developer: 29 ") && !cut.includes("Developer: 0 "));
  });

  it("lists the problems and keeps them apart from the instruction", () => {
    const text = problemsText([{ path: "src/a.ts", line: 3, severity: "error", message: "Cannot find  name 'x'.", source: "ts", code: "2304" }]);
    assert.equal(text, "Problems VS Code reports in these files:\n- src/a.ts:3: error [ts 2304]: Cannot find name 'x'.");
    assert.equal(withContext("Fix it", ["", text]), `Fix it\n\n---\n${text}`);
    assert.equal(withContext("Fix it", [""]), "Fix it");
    assert.match(checkFailedText({ command: "npm test", exitCode: 1, output: "fail\n" }), /^The project check `npm test` fails \(exit code 1\)[\s\S]*```\nfail\n```$/);
  });

  it("follows relative imports in TypeScript and Python", () => {
    const files = new Set(["src/util.ts", "src/lib/index.ts", "src/view.tsx", "pkg/models.py", "pkg/__init__.py", "pkg/sub/helpers.py"]);
    const exists = (p: string) => files.has(p);
    const ts = "import { a } from './util.js';\nimport * as lib from \"./lib\";\nconst v = require('./view');\nimport x from 'react';";
    assert.deepEqual(importedFiles("src/main.ts", ts, exists), ["src/util.ts", "src/lib/index.ts", "src/view.tsx"]);
    const py = "from .models import User\nfrom .sub import helpers\nimport os\n";
    assert.deepEqual(importedFiles("pkg/api.py", py, exists), ["pkg/models.py", "pkg/sub/helpers.py"]);
    assert.deepEqual(importedFiles("pkg/api.py", "from ..outside import x", exists), []);
  });

  it("picks the names worth looking up", () => {
    assert.deepEqual(identifiers("const total = computeTotal(items); return total + computeTotal(other);", 3), ["total", "computeTotal", "items"]);
  });
});

describe("commit messages and pull requests", () => {
  it("cleans the model's answer", () => {
    assert.equal(cleanAnswer("```text\nFix the parser\n\nCo-Authored-By: Bot <b@x>\n```"), "Fix the parser");
    assert.equal(cleanAnswer("\"Add logging\""), "Add logging");
    assert.equal(cleanAnswer("Add logging\n\n- one"), "Add logging\n\n- one");
  });

  it("reads a diff and writes the demo message from it", () => {
    assert.deepEqual(diffStats(DIFF), [{ path: "src/app.ts", added: 2, removed: 1 }, { path: "README.md", added: 1, removed: 1 }]);
    assert.equal(demoCommitMessage(DIFF), "Update 2 files\n\n- src/app.ts: +2 -1\n- README.md: +1 -1");
  });

  it("demo mode answers the commit and pull request prompts from the diff", async () => {
    const demo = new DemoClient(1, 1);
    const files = [{ path: DIFF_FILE, content: DIFF }];
    assert.match((await demo.ask({ question: COMMIT_PROMPT, files })).answer, /^Update 2 files/);
    assert.match((await demo.ask({ question: PR_PROMPT, files })).answer, /^# Update 2 files\n[\s\S]*## How to test/);
    assert.doesNotMatch(COMMIT_PROMPT + PR_PROMPT, /Co-Authored-By:/);
  });
});

function ndjson(lines: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // Cut the lines in odd places, as a network would.
      const text = lines.join("");
      for (let i = 0; i < text.length; i += 7) {
        controller.enqueue(encoder.encode(text.slice(i, i + 7)));
      }
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "Content-Type": "application/x-ndjson" } });
}

describe("streamed answers", () => {
  it("calls back with every piece and returns the whole answer", async () => {
    let url = "";
    const client = new ServerClient("http://localhost:1", async () => "t", (async (u: string) => {
      url = u;
      return ndjson(['{"delta":"Hola, "}\n', '{"delta":"¿qué tal?"}\n', '{"done":true,"tokens":12}\n']);
    }) as typeof fetch);
    const pieces: string[] = [];
    const answer = await client.askStream({ question: "q", files: [] }, (p) => pieces.push(p));
    assert.ok(url.endsWith("/v1/assist/ask/stream"));
    assert.deepEqual(pieces, ["Hola, ", "¿qué tal?"]);
    assert.deepEqual(answer, { answer: "Hola, ¿qué tal?", tokens: 12 });
  });

  it("reports an error sent in the middle and an answer cut off", async () => {
    const failing = new ServerClient("http://localhost:1", async () => "t", (async () =>
      ndjson(['{"delta":"Ho"}\n', '{"error":"Sign in again","status":401,"auth":"sign_in"}\n'])) as typeof fetch);
    await assert.rejects(failing.askStream({ question: "q", files: [] }, () => undefined), (e: ApiError) => e.status === 401 && e.needsSignIn);
    const cut = new ServerClient("http://localhost:1", async () => "t", (async () => ndjson(['{"delta":"Ho"}\n'])) as typeof fetch);
    await assert.rejects(cut.askStream({ question: "q", files: [] }, () => undefined), /cut off/);
  });

  it("demo mode streams the same answer it gives at once", async () => {
    const demo = new DemoClient(1, 1);
    assert.deepEqual((await demo.info()).features, ["ask_stream", "project_guide", "tools", "agent", "agent_plan", "usage", "limits", "summary", "team", "complete", "next_edit", "model_choice", "feedback", "status"]);
    const pieces: string[] = [];
    const streamed = await demo.askStream({ question: "q", files: [] }, (p) => pieces.push(p));
    assert.ok(pieces.length > 3);
    assert.equal(pieces.join(""), streamed.answer);
    assert.equal(streamed.answer, (await demo.ask({ question: "q", files: [] })).answer);
  });
});

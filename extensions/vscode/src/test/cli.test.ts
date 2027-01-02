// The command line, as a program of its own: what it writes, what it asks and what it leaves in the project.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { applyChanges } from "../cli/apply";
import { plain } from "../cli/terminal";

const MAIN = path.join(__dirname, "..", "cli", "main.js");
const made: string[] = [];
after(() => made.forEach((folder) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 })));

function project(): string {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devf-cli-")));
  made.push(root);
  fs.writeFileSync(path.join(root, "prices.txt"), "one\ntwo\nthree\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}

function patogramer(root: string, args: string[], input = ""): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN, ...args], { cwd: root, env: { ...process.env, PATOGRAMER_LANGUAGE: "en", PATOLINK_URL: "", PATOLINK_API_TOKEN: "" } });
    let output = "";
    child.stdout.on("data", (data) => (output += String(data)));
    child.stderr.on("data", (data) => (output += String(data)));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
    child.stdin.end(input);
  });
}

const DEMO_FILE = "patogramer-demo.md";

test("answers a question and ends", async () => {
  const { code, output } = await patogramer(project(), ["chat", "find three", "--demo"]);
  assert.equal(code, 0, output);
  assert.match(output, /- search_code three/);
  assert.match(output, /Demo mode/);
});

test("does a task, asks, and only then changes the project", async () => {
  const root = project();
  const { code, output } = await patogramer(root, ["code", "add a note", "--demo"], "y\ny\n");
  assert.equal(code, 0, output);
  assert.match(output, /git status --short[\s\S]*Allow it\?[\s\S]*Apply the changes to 1 file\?/);
  assert.ok(fs.existsSync(path.join(root, DEMO_FILE)), output);
});

test("leaves the project as it was without a yes", async () => {
  for (const input of ["n\nn\n", ""]) {
    const root = project();
    const { output } = await patogramer(root, ["code", "add a note", "--demo"], input);
    assert.match(output, /Discarded/);
    assert.ok(!fs.existsSync(path.join(root, DEMO_FILE)), output);
  }
});

test("changes the mode in a conversation", async () => {
  const root = project();
  const { code, output } = await patogramer(root, ["--demo"], "hello\n/code add a note\ny\ny\n/what\n/exit\n");
  assert.equal(code, 0, output);
  assert.match(output, /chat> [\s\S]*code> /);
  assert.ok(fs.existsSync(path.join(root, DEMO_FILE)), output);
});

test("Ctrl+C stops the task and not the program; with nothing running, it leaves", async () => {
  const root = project();
  // The program believes that it has a terminal: Ctrl+C arrives as a key.
  const pretend = `process.stdin.isTTY = process.stdout.isTTY = true; process.stdin.setRawMode = () => process.stdin; require(${JSON.stringify(MAIN)});`;
  const child = spawn(process.execPath, ["-e", pretend, "--", "--demo"], { cwd: root, env: { ...process.env, PATOGRAMER_LANGUAGE: "en", NO_COLOR: "1" } });
  let output = "";
  const script: Array<[RegExp, string]> = [
    [/chat> /, "/code add a note\r"], [/Allow it\?.*\) /, "\u0003"],
    [/Apply the changes.*\) /, "n\r"], // what was done until then is still offered
    [/Cancelled[\s\S]*code> /, "\u0003"],
  ];
  child.stdout.on("data", (data) => {
    output += String(data);
    if (script.length && script[0][0].test(output)) {
      child.stdin.write(script.shift()![1]);
    }
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 0, output);
  assert.equal(script.length, 0, output);
  assert.ok(!fs.existsSync(path.join(root, DEMO_FILE)), output);
});

test("says what is wrong", async () => {
  const unknown = await patogramer(project(), ["dance"]);
  assert.equal(unknown.code, 2);
  const nobody = await patogramer(project(), ["chat", "hello", "--url", "http://127.0.0.1:1"]);
  assert.equal(nobody.code, 1);
  assert.match(nobody.output, /Cannot reach the Patolink server/);
});

test("joins the changes with what the developer did meanwhile, and never writes over it", async () => {
  const root = project();
  const read = () => fs.readFileSync(path.join(root, "prices.txt"), "utf8");
  const change = { path: "prices.txt", action: "modify" as const, before: "one\ntwo\nthree\nfour\nfive\n", after: "ONE\ntwo\nthree\nfour\nfive\n" };
  fs.writeFileSync(path.join(root, "prices.txt"), "one\r\ntwo\r\nthree\r\nfour\r\nFIVE\r\n");
  assert.deepEqual(await applyChanges(root, [change], []), []);
  assert.equal(read(), "ONE\r\ntwo\r\nthree\r\nfour\r\nFIVE\r\n");

  fs.writeFileSync(path.join(root, "prices.txt"), "mine\n");
  assert.deepEqual(await applyChanges(root, [change], []), ["prices.txt"]);
  assert.deepEqual(await applyChanges(root, [{ ...change, action: "delete", after: undefined }], []), ["prices.txt"]);
  assert.equal(read(), "mine\n");
});

test("what a model says cannot hide anything in the terminal", () => {
  assert.equal(plain("rm -rf x\u001b[2K\rls\u202e\n\tok"), "rm -rf x[2Kls\n\tok");
});

// The command line, as a program of its own: what it writes, what it asks and what it leaves in the project.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { applyChanges } from "../cli/apply";
import { Editor } from "../cli/editor";
import { Markdown, widthOf, wrap } from "../cli/paint";
import { plain } from "../cli/ui";
import { Screen } from "./screen";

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
  assert.match(output, /- Searched for “three”/);
  assert.match(output, /Demo mode/);
});

test("does a task, asks, and only then changes the project", async () => {
  const root = project();
  const { code, output } = await patogramer(root, ["code", "add a note", "--demo"], "y\ny\n");
  assert.equal(code, 0, output);
  assert.match(output, /git status --short[\s\S]*y: Allow[\s\S]*Apply the changes to 1 file\?/);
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
  assert.match(output, /chat>[\s\S]*code>/);
  assert.ok(fs.existsSync(path.join(root, DEMO_FILE)), output);
});

/** The application in a terminal that is not there: what it draws goes to a screen, and the keys are written. */
class Window {
  readonly screen = new Screen(80, 40);
  readonly ended: Promise<number | null>;
  private readonly child;

  constructor(readonly root: string, ...args: string[]) {
    const pretend = `for (const s of [process.stdin, process.stdout]) s.isTTY = true; process.stdout.columns = 80; process.stdout.rows = 40; process.stdin.setRawMode = () => process.stdin; require(${JSON.stringify(MAIN)});`;
    this.child = spawn(process.execPath, ["-e", pretend, "--", "--demo", ...args], { cwd: root, env: { ...process.env, PATOGRAMER_LANGUAGE: "en", NO_COLOR: "1" } });
    this.child.stdout.setEncoding("utf8").on("data", (data: string) => this.screen.write(data));
    this.child.stderr.setEncoding("utf8").on("data", (data: string) => this.screen.write(data));
    this.ended = new Promise((resolve) => this.child.on("close", resolve));
  }

  press(keys: string): void {
    this.child.stdin.write(keys);
  }

  async see(what: RegExp): Promise<void> {
    for (const until = Date.now() + 15_000; Date.now() < until;) {
      if (what.test(this.screen.text)) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    this.child.kill();
    assert.fail(`${what} is not on the screen:\n${this.screen.text}`);
  }

  /** A question does not take the keys that were already on their way. */
  async answer(what: RegExp, key: string): Promise<void> {
    await this.see(what);
    await new Promise((resolve) => setTimeout(resolve, 500));
    this.press(key);
  }
}

const SHIFT_TAB = "\u001b[Z";
const CTRL_C = "\u0003";
const DOWN = "\u001b[B";

test("the application: a question, a task, and out", async () => {
  const window = new Window(project());
  await window.see(/Patogramer[\s\S]*❯ Ask something[\s\S]*chat: changes nothing/);
  window.press("find three\r");
  await window.see(/● Searched for “three”/);
  window.press(SHIFT_TAB); // it may still be answering
  await window.see(/❯ Describe a task[\s\S]*program: works in a copy/);
  window.press("add a note\r");
  await window.answer(/git status --short\s+❯ Allow \(y\)\s+Always[^\n]*\s+No \(n\)/, "\r");
  await window.answer(/patogramer-demo\.md New \+3 -0[\s\S]*Apply the changes to 1 file\?\s+❯ Apply/, "\r");
  await window.see(/Applied to 1 file\.[\s\S]*❯ Describe a task/);
  assert.ok(fs.existsSync(path.join(window.root, DEMO_FILE)));
  window.press("/exit\r");
  assert.equal(await window.ended, 0);
  assert.equal(window.screen.text.match(/╭/g)?.length, 1, `only the welcome stays:\n${window.screen.text}`);
});

test("the application: Ctrl+C stops the task and not the program; twice with nothing running, it leaves", async () => {
  const window = new Window(project(), "code");
  await window.see(/❯ Describe a task/);
  window.press("add a note\r");
  await window.answer(/❯ Allow/, CTRL_C);
  await window.answer(/Not finished[\s\S]*❯ Apply/, DOWN);
  await window.see(/❯ Discard/);
  window.press("\r");
  await window.see(/✖ Cancelled\.[\s\S]*❯ Describe a task/);
  assert.ok(!fs.existsSync(path.join(window.root, DEMO_FILE)));
  window.press(CTRL_C);
  await window.see(/Ctrl\+C again to leave/);
  window.press(CTRL_C);
  assert.equal(await window.ended, 0);
});

test("the application: menus and pasted text", async () => {
  const window = new Window(project());
  await window.see(/❯ Ask something/);
  window.press("/c");
  await window.see(/❯ \/c [\s\S]*\/chat[\s\S]*\/code/);
  window.press(`${DOWN}\t`);
  await window.see(/❯ \/code /);
  window.press("\u0015see @pri");
  await window.see(/❯ see @pri[\s\S]*prices\.txt/);
  window.press("\r");
  await window.see(/❯ see @prices\.txt /);
  window.press("\u001b[200~one\rtwo\u001b[201~");
  await window.see(/prices\.txt one[^\n]*\n[^\n]* two /);
  window.press(" three\rfour"); // a terminal that does not say that it is pasted
  await window.see(/two three[^\n]*\n[^\n]* four /);
  window.press("\r");
  await window.see(/Demo mode[\s\S]*❯ Ask something/);
  window.press(CTRL_C + CTRL_C);
  assert.equal(await window.ended, 0);
});

test("the text box edits what the eye sees, and remembers", () => {
  const editor = new Editor();
  const key = (name: string, ctrl = false) => editor.key(name, { ctrl, meta: false });
  editor.insert("año 👩‍💻 x");
  key("left");
  key("left");
  key("backspace");
  assert.equal(editor.text, "año  x");
  key("home");
  key("right", true);
  editor.insert("s");
  assert.equal(editor.text, "años  x");
  assert.equal(editor.take(), "años  x");
  editor.insert("one\ntwo");
  key("up");
  assert.equal(editor.at, 3);
  key("up");
  assert.equal(editor.text, "años  x");
  key("down");
  assert.equal(editor.text, "one\ntwo");
  editor.set("abcdef");
  assert.deepEqual(editor.layout(3), { lines: ["abc", "def", ""], row: 2, column: 0 });
  editor.at = 3;
  assert.deepEqual([editor.layout(3).row, editor.layout(3).column], [1, 0]);
});

test("texts fit in the terminal", () => {
  assert.equal(widthOf("日本 👍é"), 8);
  assert.deepEqual(wrap("one two three", 10), ["one two", "three"]);
  assert.ok(wrap("a ".repeat(50) + "b".repeat(50), 20, "  ").every((line) => widthOf(line) <= 20));
  const markdown = new Markdown();
  assert.deepEqual(markdown.line("- item", 40), ["• item"]);
  markdown.line("```py", 40);
  assert.match(markdown.line("- not an item", 40)[0], /- not an item/);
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

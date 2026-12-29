// What Git knows, for the model: both sides of a conflict and the history of some lines. And the levels of the agent.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { conflictText, conflictedFiles, conflictsIn, hasMarks, keepBoth } from "../core/conflicts";
import { AgentEffort, LEVELS, levelOf } from "../core/effort";
import { lineHistory, linesBefore } from "../core/lineHistory";

const made: string[] = [];
after(() => made.forEach((folder) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })));

/** A repository, and how to work in it. */
function repository() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devf-git-")));
  made.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=private@example.com", ...args], { cwd: root, stdio: "pipe", encoding: "utf8" });
  const fails = (...args: string[]) => assert.throws(() => git(...args));
  const file = (name: string) => path.join(root, name);
  const commit = (message: string, name: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "private@example.com");
  git("config", "core.autocrlf", "false");
  return { root, git, fails, file, commit, read: (name: string) => fs.readFileSync(file(name), "utf8") };
}

const MARKED = "a\n<<<<<<< HEAD\nours\n||||||| base\nwas\n=======\ntheirs\n>>>>>>> other\nb\n";

test("the marks of a conflict are found, and only those", () => {
  assert.deepEqual(conflictsIn(MARKED), [1]);
  assert.deepEqual(conflictsIn(MARKED.replace(/\n/g, "\r\n") + MARKED), [1, 10]);
  assert.deepEqual(conflictsIn("Title\n=======\ntext\n"), [], "a title of Markdown");
  assert.deepEqual(conflictsIn("<<<<<<< HEAD\nours\n"), []);
  assert.ok(hasMarks("ours\n>>>>>>> other\n"), "half resolved");
  assert.ok(!hasMarks("Title\n=======\n"));
  assert.equal(keepBoth(MARKED), "a\nours\ntheirs\nb\n");
  assert.equal(keepBoth("Title\n=======\n"), "Title\n=======\n");
});

test("the model gets what each side of a conflict wanted", async () => {
  const { root, git, fails, commit, read } = repository();
  commit("Prices", "src/price año.cs", "int vat = 21;\n");
  git("checkout", "-q", "-b", "other");
  commit("Read the VAT from the settings", "src/price año.cs", "int vat = Settings.Vat;\n");
  git("checkout", "-q", "main");
  commit("The VAT goes down", "src/price año.cs", "int vat = 10;\n");
  fails("merge", "other");
  assert.deepEqual(await conflictedFiles(root), ["src/price año.cs"]);
  assert.equal(conflictsIn(read("src/price año.cs")).length, 1);
  const text = await conflictText(root, ["src/price año.cs"], 13_000);
  assert.match(text, /lower side \(before >>>>>>>\) is the branch that is being merged into it/);
  assert.match(text, /the upper side\. Its commits:\n\w+ [\d-]+ The VAT goes down\nWhat it changed:\n@@[^]*-int vat = 21;\n\+int vat = 10;/);
  assert.match(text, /the lower side\. Its commits:\n\w+ [\d-]+ Read the VAT from the settings\nWhat it changed:\n@@[^]*\+int vat = Settings\.Vat;/);
  assert.doesNotMatch(text, /private@example/);

  git("merge", "--abort");
  git("checkout", "-q", "other");
  fails("rebase", "main");
  const rebasing = await conflictText(root, ["src/price año.cs"], 13_000);
  assert.match(rebasing, /lower side \(before >>>>>>>\) is the developer's own commit that is being moved/);
  assert.match(rebasing, /the lower side\. Its commits:\n\w+ [\d-]+ Read the VAT/);
  assert.match(rebasing, /the upper side\. Its commits:\n\w+ [\d-]+ The VAT goes down/);
});

test("what goes to the model about conflicts fits, and leaves secrets out", async () => {
  const { root, git, fails, commit } = repository();
  const lines = (what: string) => Array.from({ length: 900 }, (_, i) => `${what} ${i}`).join("\n");
  const both = (message: string, text: string) => {
    fs.writeFileSync(path.join(root, ".env"), `KEY=${text}\n`);
    commit(message, "a.txt", lines(text));
  };
  both("one", "one");
  git("checkout", "-q", "-b", "other");
  both("two", "two");
  git("checkout", "-q", "main");
  both("three", "three");
  fails("merge", "other");
  const text = await conflictText(root, [".env", "a.txt"], 6000);
  assert.ok(text.length <= 6000, String(text.length));
  assert.match(text, /the lower side/);
  assert.doesNotMatch(text, /KEY=/);
});

test("the lines of now are found in the commit, whatever was written above", () => {
  const before = "a\nb\nc\nd\n";
  assert.deepEqual(linesBefore(before, "new\nnew\na\nb\nc\nd\n", 4, 5), { start: 2, end: 3, changed: false });
  assert.deepEqual(linesBefore(before, "a\nb\nX\nd\n", 2, 4), { start: 2, end: 4, changed: true });
  assert.equal(linesBefore(before, "a\nX\nY\nb\nc\nd\n", 2, 3), undefined);
});

test("the history of some lines tells why they are so", async () => {
  const { root, commit, file } = repository();
  commit("First", "sub/a.cs", "// one\nint limit = 5;\n// end\n");
  commit("Raise the limit\n\nThe warehouse asked for it: see issue 42.", "sub/a.cs", "// one\nint limit = 50;\n// end\n");
  commit("Another thing", "sub/a.cs", "// uno\nint limit = 50;\n// end\n");
  const now = "// not committed\r\n// uno\r\nint limit = 50;\r\n// end\r\n";
  const history = (start: number, end: number, name = "sub/a.cs") => lineHistory(root, name, now, start, end, 13_000);
  const text = (await history(3, 3))!;
  assert.match(text, /Commit \w+ [\d-]+\nRaise the limit\n\nThe warehouse asked for it: see issue 42\.\n@@[^]*-int limit = 5;\n\+int limit = 50;[^]*Commit \w+ [\d-]+\nFirst/);
  assert.doesNotMatch(text, /Another thing|private@example|not committed yet/);
  assert.match((await history(1, 3))!, /not committed yet/);
  assert.equal(await history(1, 1), undefined, "written just now");
  fs.writeFileSync(file("new.cs"), "x\n");
  assert.equal(await history(1, 1, "new.cs"), undefined);
  assert.ok((await lineHistory(root, "sub/a.cs", now, 2, 4, 1200))!.length <= 1200);
});

test("the levels of the agent, and what is chosen by hand", () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8")) as { contributes: { configuration: Array<{ properties: Record<string, { default: unknown }> }> } };
  const properties = Object.assign({}, ...manifest.contributes.configuration.map((section) => section.properties)) as Record<string, { default: unknown }>;
  const defaults = Object.fromEntries(Object.keys(LEVELS.balanced).map((name) => [name, properties[`devfactory.${name}`].default])) as unknown as AgentEffort;
  assert.equal(levelOf(defaults), "balanced");
  assert.equal(levelOf(LEVELS.quick), "quick");
  assert.equal(levelOf(LEVELS.thorough), "thorough");
  assert.equal(levelOf({ ...LEVELS.quick, agentReview: true }), "custom");
  assert.equal(levelOf({ ...LEVELS.quick, agentModel: "strong" }), "custom");
  assert.equal(levelOf({ ...LEVELS.quick, agentModel: "strong" }, ["agentModel", "agentMixModels"]), "quick", "with one model, it does not count");
});

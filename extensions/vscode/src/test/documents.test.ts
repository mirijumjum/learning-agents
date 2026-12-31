// What the agent delivers that is not text: documents, spreadsheets, pictures...
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { AgentTools } from "../core/agentTools";
import { MAX_DOCUMENT_BYTES } from "../core/documents";
import { Permissions } from "../core/permissions";
import { ProposalConversation } from "../core/proposal";
import { reportOf } from "../core/report";
import { shareWork } from "../core/sharedWork";
import { Toolbox } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";

const made: string[] = [];
after(() => made.forEach((folder) => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })));

function folder(): string {
  const created = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "devf-documents-")));
  made.push(created);
  return created;
}

const WORD = Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 255, 13, 10, 0]);
const OTHER = Buffer.from([0x50, 0x4b, 3, 4, 0, 1, 2, 3]);
const PDF = Buffer.from("%PDF-1.4\nonly letters\n%%EOF\n"); // looks like text

function project(): string {
  const root = folder();
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  fs.writeFileSync(path.join(root, "old.docx"), WORD);
  fs.writeFileSync(path.join(root, "logo.png"), WORD);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
  return root;
}

const put = (copy: WorkCopy, name: string, bytes: Buffer | string) => fs.writeFileSync(path.join(copy.folder, name), bytes);

test("the documents the agent makes, changes or deletes are delivered as they are", async () => {
  const copy = await WorkCopy.create(project(), [], [], undefined, folder());
  try {
    put(copy, "report.pdf", PDF);
    put(copy, "old.docx", OTHER);
    fs.rmSync(path.join(copy.folder, "logo.png"));
    put(copy, "data.csv", "a;b\n".repeat(200_000));
    put(copy, "small.csv", "a;b\n");
    put(copy, "tool.exe", WORD);
    put(copy, "macros.xlsm", WORD);
    put(copy, "client-secret.docx", WORD);
    put(copy, "huge.png", Buffer.alloc(MAX_DOCUMENT_BYTES + 1));
    const { changes, documents, skipped } = await copy.changes();
    assert.deepEqual(changes.map((c) => c.path), ["small.csv"]);
    assert.deepEqual(documents.map((d) => [d.path, d.action]), [["data.csv", "create"], ["logo.png", "delete"], ["old.docx", "modify"], ["report.pdf", "create"]]);
    assert.deepEqual(documents[3].after, PDF);
    assert.deepEqual([documents[2].before, documents[2].after], [WORD, OTHER]);
    assert.deepEqual(skipped.sort(), ["client-secret.docx", "huge.png", "macros.xlsm", "tool.exe"]);
  } finally {
    copy.dispose();
  }
});

test("a document still to be decided is there when the agent starts again", async () => {
  const copy = await WorkCopy.create(project(), [], [{ path: "docs/new.xlsx", content: undefined, bytes: WORD }], undefined, folder());
  try {
    assert.deepEqual((await copy.changes()).documents.map((d) => [d.path, d.after]), [["docs/new.xlsx", WORD]]);
  } finally {
    copy.dispose();
  }
});

test("the documents of the helpers go with the agent's", async () => {
  const copy = await WorkCopy.create(project(), [], [], undefined, folder());
  try {
    const parts = ["one", "two"].map((title) => ({ title, task: title, simple: false }));
    const text = await shareWork(copy, parts, async (part, own) => {
      put(own, `${part.title}.docx`, WORD);
      put(own, "old.docx", part.title === "one" ? OTHER : PDF);
      return "done";
    }, new AbortController().signal);
    assert.deepEqual((await copy.changes()).documents.map((d) => d.path), ["old.docx", "one.docx", "two.docx"]);
    assert.deepEqual(copy.readBytes("old.docx"), OTHER);
    assert.match(text, /NOT included[^\n]*old\.docx/);
  } finally {
    copy.dispose();
  }
});

test("a document is not written as if it were text", async () => {
  const copy = await WorkCopy.create(project(), [], [], undefined, folder());
  try {
    const box = new Toolbox(copy.folder, { read: async (name) => copy.read(name), unsaved: () => [] });
    new AgentTools(copy, box, new Permissions("auto", async () => ({ answer: "no" }), new Set<string>()), { check: undefined, changed: false, proves: false, onPlan: () => undefined, onOutput: () => undefined });
    const { text } = await box.run({ id: "1", name: "write_file", arguments: { path: "x.docx", content: "hello" } }, 8000, new AbortController().signal);
    assert.match(text, /not a text file.*run_command/);
    assert.equal(fs.existsSync(path.join(copy.folder, "x.docx")), false);
  } finally {
    copy.dispose();
  }
});

test("a proposal has the documents next to the changes, and the model never gets them", () => {
  const root = project();
  const conversation = new ProposalConversation("edit", [{ path: "a.txt", content: "one\n" }], undefined);
  const documents = [
    { path: "new.docx", action: "create" as const, before: undefined, after: WORD },
    { path: "old.docx", action: "modify" as const, before: WORD, after: OTHER },
  ];
  conversation.accept("do it", { summary: "s", tokens: 1, changes: [{ path: "a.txt", action: "modify", content: "two\n", diff: "" }], documents });
  const [text, created, changed] = conversation.changes;
  assert.deepEqual([text.size, created.size, changed.size], [undefined, WORD.length, OTHER.length]);
  assert.deepEqual(conversation.files.map((f) => f.path), ["a.txt"]);
  assert.equal(created.unifiedDiff(), "");
  assert.deepEqual([created.documentConflicts(root), changed.documentConflicts(root)], [false, false]);
  fs.writeFileSync(path.join(root, "old.docx"), PDF);
  assert.equal(changed.documentConflicts(root), true);
  conversation.markApplied(created);
  conversation.discard(changed);
  assert.deepEqual([created.status, changed.status], ["applied", "discarded"]);
  conversation.accept("more", { summary: "s", tokens: 1, changes: [] });
  assert.deepEqual(conversation.changes.map((c) => c.path), ["a.txt"]);
});

test("there is a report even if the agent only leaves documents", () => {
  const work = { check: { command: undefined, exitCode: undefined, refused: false }, changes: [], clashes: [], skipped: [] };
  assert.equal(reportOf(work), undefined);
  assert.ok(reportOf({ ...work, documents: ["a.docx"] }));
});

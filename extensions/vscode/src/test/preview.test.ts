import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findLinks, resolveLink } from "../core/links";
import { LineEdit, PreviewModel, hunkLength } from "../core/previewModel";
import { ProposalConversation } from "../core/proposal";
import { around, changedWords } from "../core/wordDiff";

const ORIGINAL = ["using System;", "", "class Calc", "{", "    int Add(int a, int b) => a - b;", "    // keep", "    int Old() => 0;", "}"].join("\n") + "\n";
const PROPOSED = ["using System;", "using System.Linq;", "", "class Calc", "{", "    int Add(int a, int b) => a + b;", "    // keep", "}"].join("\n") + "\n";

/** The document as the editor would hold it, edited the way the extension edits it. */
class Doc {
  lines: string[];
  constructor(model: PreviewModel) {
    this.lines = [...model.previewLines];
  }
  apply(edit: LineEdit | undefined): void {
    if (edit) {
      this.lines.splice(edit.start, edit.end - edit.start, ...edit.lines);
    }
  }
  get text(): string {
    return this.lines.join("\n") + "\n";
  }
}

describe("words that change inside a line", () => {
  const pieces = (before: string[], after: string[]) => changedWords(before, after).map((c, i) => (c.old === undefined ? undefined : c.pieces.map((p) => after[i].slice(p.start, p.end))));

  it("marks only the different words", () => {
    assert.deepEqual(pieces(["    return a - b;"], ["    return a + b;"]), [["+"]]);
    assert.deepEqual(pieces(["int Sides = 3;"], ["long Sides = 4;"]), [["long"], ["4"]].flat().length ? [["long", "4"]] : []);
    assert.deepEqual(pieces(["call(a, b);"], ["call(a);"]), [[]], "something taken out marks nothing");
    assert.deepEqual(pieces(["año = 1"], ["años = 1"]), [["años"]]);
  });

  it("pairs each line with the one it comes from", () => {
    assert.deepEqual(pieces(["int a = 1;", "int b = 2;"], ["// new", "int a = 1L;", "int b = 3;"]), [undefined, ["1L"], ["3"]]);
    assert.deepEqual(pieces(["foo(bar)"], ["while (x) {"]), [undefined], "another line, not a changed one");
    assert.equal(changedWords(Array.from({ length: 300 }, (_, i) => `x ${i}`), Array.from({ length: 300 }, (_, i) => `x ${i} y`)).length, 300);
  });

  it("cuts long lines around the change", () => {
    const line = `    ${"a".repeat(100)} CHANGE ${"b".repeat(100)}`;
    const cut = around(line, line.indexOf("CHANGE"));
    assert.ok(cut.includes("CHANGE") && cut.startsWith("…") && cut.endsWith("…") && cut.length <= 62, cut);
    assert.equal(around("   short ", 0), "short");
  });
});

describe("files named in the chat", () => {
  const files = ["src/Calc.cs", "src/a/x.ts", "src/b/x.ts", ".github/workflows/tests.yml", "package.json", "año/día.md", "app/(main)/my page.tsx"];
  const exists = (f: string) => files.includes(f);

  it("finds the ones that exist, with their line", () => {
    const text = "Mira `src/Calc.cs:12`, Calc.cs:3-5, (src/a/x.ts), `app/(main)/my page.tsx`, .github/workflows/tests.yml#L4 y año/día.md. No: console.log, e.g. https://x.com/package.json, x.ts, nope/Calc.cs:1.";
    assert.deepEqual(findLinks(text, files, exists), ["src/Calc.cs:12", "Calc.cs:3-5", "src/a/x.ts", ".github/workflows/tests.yml#L4", "año/día.md", "app/(main)/my page.tsx"]);
  });

  it("resolves names without their folder only when there is no doubt", () => {
    assert.deepEqual(resolveLink("Calc.cs:3-5", files, exists), { path: "src/Calc.cs", line: 3 });
    assert.deepEqual(resolveLink("src\\Calc.cs", files, exists), { path: "src/Calc.cs", line: 1 });
    assert.equal(resolveLink("x.ts", files, exists), undefined);
    assert.equal(resolveLink("../secret.txt", files, exists), undefined);
  });
});

describe("proposal shown in the file", () => {
  it("splits the proposal into added, deleted and modified blocks", () => {
    // Next to each other, a changed line and a removed one are one modified block.
    assert.deepEqual(new PreviewModel("a\nb\nc\n", "a\nB\n").hunks.map((h) => [h.kind, h.oldLines.length, h.newLines.length]), [["modify", 2, 1]]);
    const model = new PreviewModel(ORIGINAL, PROPOSED);
    assert.deepEqual(model.hunks.map((h) => [h.kind, h.start, hunkLength(h)]), [["add", 1, 1], ["modify", 5, 1], ["delete", 7, 1]]);
    // While shown, the document has the new lines and still the deleted one.
    assert.deepEqual(model.previewLines, ["using System;", "using System.Linq;", "", "class Calc", "{", "    int Add(int a, int b) => a + b;", "    // keep", "    int Old() => 0;", "}"]);
    for (const hunk of model.hunks) {
      assert.deepEqual(model.previewLines.slice(hunk.start, hunk.start + hunkLength(hunk)), hunk.kind === "delete" ? hunk.oldLines : hunk.newLines);
    }
  });

  it("accepting every block gives the proposal; rejecting every block gives the original", () => {
    for (const [action, expected] of [["accept", PROPOSED], ["reject", ORIGINAL]] as const) {
      const model = new PreviewModel(ORIGINAL, PROPOSED);
      const doc = new Doc(model);
      for (const hunk of [...model.hunks]) {
        doc.apply(model[action](hunk.id));
      }
      assert.equal(doc.text, expected, action);
      assert.ok(model.done);
    }
  });

  it("mixes decisions in any order and keeps the other blocks in place", () => {
    const model = new PreviewModel(ORIGINAL, PROPOSED);
    const doc = new Doc(model);
    const [add, modify, del] = model.hunks;
    doc.apply(model.accept(del.id)); // the last one first
    doc.apply(model.reject(add.id)); // moves the others up a line
    assert.equal(modify.start, 4);
    assert.deepEqual(doc.lines.slice(modify.start, modify.start + 1), modify.newLines);
    doc.apply(model.accept(modify.id));
    assert.equal(doc.text, ["using System;", "", "class Calc", "{", "    int Add(int a, int b) => a + b;", "    // keep", "}"].join("\n") + "\n");
    assert.deepEqual([model.accepted, model.rejected], [2, 1]);
  });

  it("follows the developer's own edits", () => {
    const model = new PreviewModel(ORIGINAL, PROPOSED);
    const [add, modify, del] = model.hunks;
    // Two lines typed at the top of the file: every block moves down.
    assert.deepEqual(model.externalChange(0, 0, 0, 0, 2), []);
    assert.deepEqual([add.start, modify.start, del.start], [3, 7, 9]);
    // Typing inside the modified line: that block leaves the preview as it is (accepted).
    assert.deepEqual(model.externalChange(7, 10, 7, 12, 0).map((h) => h.id), [modify.id]);
    // A line removed above the deletion: it moves up; the deletion is still pending.
    model.externalChange(5, 0, 6, 0, 0);
    assert.equal(del.start, 8);
    assert.deepEqual(model.hunks.map((h) => h.id), [add.id, del.id]);
    // Editing the red lines keeps them: the deletion counts as rejected.
    model.externalChange(8, 0, 8, 4, 0);
    assert.deepEqual([model.accepted, model.rejected], [1, 1]);
  });

  it("handles a new file and an emptied file", () => {
    const fromNothing = new PreviewModel("", "a\nb\n");
    assert.deepEqual(fromNothing.hunks.map((h) => [h.kind, h.start, hunkLength(h)]), [["add", 0, 2]]);
    const toNothing = new PreviewModel("a\nb\n", "");
    assert.deepEqual(toNothing.hunks.map((h) => [h.kind, h.start, hunkLength(h)]), [["delete", 0, 2]]);
    assert.equal(new PreviewModel("same\n", "same\r\n").hunks.length, 0);
  });

  it("settles a file reviewed block by block as the conversation's new starting point", () => {
    const conversation = new ProposalConversation("edit", [{ path: "Calc.cs", content: ORIGINAL }], undefined);
    conversation.accept("go", { summary: "s", tokens: 1, changes: [{ path: "Calc.cs", action: "modify", content: PROPOSED, diff: "" }] });
    const [change] = conversation.changes;
    const partial = ORIGINAL.replace("a - b", "a + b");
    conversation.settle(change, partial, true);
    assert.equal(change.status, "applied");
    assert.equal(conversation.request("next").files[0].content, partial);
    conversation.accept("next", { summary: "s", tokens: 1, changes: [] });
    assert.equal(conversation.changes.length, 0, "nothing left to apply in that file");

    conversation.follow([{ path: "Other.cs", content: "x\n" }, { path: "Calc.cs", content: `${partial}// typed by hand\n` }], undefined, "Other.cs");
    const next = conversation.request("more");
    assert.deepEqual(next.files.map((f) => f.path), ["Other.cs", "Calc.cs"], "the open file goes first");
    assert.equal(next.files[1].content, `${partial}// typed by hand\n`, "files are sent as they are now");
  });

  it("follows the open file: the file and selection of an earlier message are not sent again", () => {
    const calc = { path: "Calc.cs", content: ORIGINAL };
    const other = { path: "Other.cs", content: "x\n" };
    const conversation = new ProposalConversation("edit", [calc], { path: "Calc.cs", text: "a", start_line: 1, end_line: 1 });
    conversation.accept("go", { summary: "s", tokens: 1, changes: [{ path: "Calc.cs", action: "modify", content: PROPOSED, diff: "" }] });

    // Undecided: it is still part of the proposal, after the open file.
    conversation.follow([other], undefined, "Other.cs");
    let request = conversation.request("now this one");
    assert.deepEqual(request.files.map((f) => f.path), ["Other.cs", "Calc.cs"]);
    assert.equal(request.files[1].content, PROPOSED);
    assert.equal(request.selection, undefined);
    conversation.accept("now this one", { summary: "s", tokens: 1, changes: [{ path: "Other.cs", action: "modify", content: "y\n", diff: "" }] });
    assert.deepEqual(conversation.changes.map((c) => c.path), ["Calc.cs", "Other.cs"]);

    // Decided: gone from the next message.
    conversation.changes.forEach((c) => conversation.discard(c));
    conversation.follow([other], undefined, "Other.cs");
    request = conversation.request("again");
    assert.deepEqual(request.files, [other]);
  });
});

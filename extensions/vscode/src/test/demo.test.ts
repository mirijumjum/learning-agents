import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { DEMO_MARKER, DemoClient, addDemoComment, commentSyntax, firstChangedLine } from "../core/demo";
import { setLanguage } from "../core/i18n";
import { ProposalConversation } from "../core/proposal";
import { CancelledError } from "../core/serverClient";
import { crc32 } from "../core/zip";

const ROOT = path.resolve(__dirname, "..", "..");
const CS = "namespace Demo;\n\npublic static class Calc\n{\n    public static int Add(int a, int b) => a - b;\n}\n";
const es = JSON.parse(fs.readFileSync(path.join(ROOT, "l10n", "bundle.l10n.es.json"), "utf8")) as Record<string, string>;

describe("demo mode", () => {
  afterEach(() => setLanguage("en"));
  const demo = new DemoClient(1, 20);

  it("always gives the same answer", async () => {
    const first = await demo.ask({ question: "What does Add do?", files: [] });
    const second = await demo.ask({ question: "Something else entirely", files: [{ path: "a.py", content: "x = 1\n" }] });
    assert.equal(first.answer, second.answer);
    assert.match(first.answer, /Demo mode/);
    setLanguage("es", es);
    assert.match((await demo.ask({ question: "?", files: [] })).answer, /Modo demo/);
  });

  it("proposes a comment in the open file, above the selection, and refines it", async () => {
    const conversation = new ProposalConversation("fix", [{ path: "src/Calc.cs", content: CS }, { path: "README.md", content: "# Demo\n" }],
      { path: "src/Calc.cs", text: "a - b", start_line: 5, end_line: 5 });
    conversation.accept("Make Add add", await demo.propose(conversation.request("Make Add add")));
    assert.deepEqual(conversation.changes.map((c) => [c.path, c.action]), [["src/Calc.cs", "modify"]]);
    const lines = conversation.changes[0].change.content.split("\n");
    assert.equal(lines[4], `    // ${DEMO_MARKER}: example proposal, no model was used (Make Add add)`);
    assert.equal(lines[5], "    public static int Add(int a, int b) => a - b;");
    assert.deepEqual(conversation.changes[0].counts(), { added: 1, removed: 0 });

    // A refinement replaces the comment instead of adding a second one.
    conversation.accept("Use checked", await demo.propose(conversation.request("Use checked")));
    const refined = conversation.changes[0].change.content;
    assert.equal(refined.split(DEMO_MARKER).length - 1, 1);
    assert.match(refined, /\(Use checked\)/);
    assert.deepEqual(conversation.changes[0].counts(), { added: 1, removed: 0 });
  });

  it("uses each language's comment syntax and the kind's default text", () => {
    assert.match(addDemoComment("app.py", "#!/usr/bin/env python\nprint(1)\n", "", "tests")!, /^#!\/usr\/bin\/env python\n# DevFactory demo: .*\(the tests for this code would go here\)\nprint/);
    assert.match(addDemoComment("Main.xaml", "<?xml version=\"1.0\"?>\n<Window/>\n", "x", "edit")!, /^<\?xml.*\n<!-- DevFactory demo: .* -->\n<Window/);
    assert.match(addDemoComment("q.sql", "select 1;\n", "x", "edit")!, /^-- DevFactory demo/);
    assert.match(addDemoComment("site.css", "a{}\n", "*/ evil", "edit")!, /^\/\* DevFactory demo: .*\(\* \/ evil\) \*\/\n/);
    assert.equal(addDemoComment("data.json", "{}", "x", "edit"), undefined);
    assert.deepEqual(commentSyntax("Makefile"), { start: "#" });
    assert.deepEqual(commentSyntax("Thing.unknown"), { start: "//" });
  });

  it("explains that JSON cannot be commented, in Spanish too", async () => {
    setLanguage("es", es);
    const proposal = await demo.propose({ instruction: "x", kind: "edit", files: [{ path: "a.json", content: "{}" }], history: [] });
    assert.equal(proposal.changes.length, 0);
    assert.match(proposal.summary, /no admite comentarios/);
  });

  it("reviews with one example finding on the first changed line", async () => {
    const diff = "diff --git a/f.cs b/f.cs\n--- a/f.cs\n+++ b/f.cs\n@@ -10,3 +10,4 @@\n a\n b\n+c\n d\n";
    assert.deepEqual(firstChangedLine(diff), { path: "f.cs", line: 12 });
    const review = await demo.review({ diff, request: "", files: [] });
    assert.deepEqual(review.findings.map((f) => [f.path, f.line, f.severity]), [["f.cs", 12, "info"]]);
    assert.equal((await demo.review({ diff: "", request: "", files: [] })).findings.length, 0);
  });

  it("simulates a full task, its cancellation and its zip", async (t) => {
    const { id } = await demo.createJob({ prompt: "Add a calculator" });
    const running = await demo.getJob(id);
    assert.equal(running.status, "running");
    assert.match(running.progress[0], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00 Planning the work$/);
    await new Promise((r) => setTimeout(r, 120));
    const done = await demo.getJob(id);
    assert.equal(done.status, "done");
    assert.equal(done.progress.length, 5);
    assert.equal(done.result?.status, "passed");

    const other = await demo.createJob({ prompt: "Never mind" });
    await demo.cancelJob(other.id);
    assert.equal((await demo.getJob(other.id)).status, "cancelled");
    assert.deepEqual((await demo.listJobs()).jobs.map((j) => j.id), [other.id, id]);

    const bytes = await demo.downloadArtifacts(id);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "devfactory-zip-")), "result.zip");
    fs.writeFileSync(file, bytes);
    try {
      const out = execFileSync("python", ["-c", "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(z.read('README.txt').decode())", file], { encoding: "utf8" });
      assert.match(out, /Task: Add a calculator/);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        t.skip("python is not installed: zip not checked");
        return;
      }
      throw error;
    }
  });

  it("can be cancelled while it 'thinks'", async () => {
    const slow = new DemoClient(5_000);
    const abort = new AbortController();
    const answer = slow.ask({ question: "?", files: [] }, abort.signal);
    abort.abort();
    await assert.rejects(answer, CancelledError);
  });

  it("computes the standard CRC-32", () => {
    assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  });
});

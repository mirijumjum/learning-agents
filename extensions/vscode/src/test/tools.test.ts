import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { SourceFile, ToolCall, ToolUse } from "../core/models";
import { ProposalConversation } from "../core/proposal";
import { CancelledError } from "../core/serverClient";
import { MAX_ROUNDS, Tools, askWithTools } from "../core/toolLoop";
import { Toolbox } from "../core/toolbox";

const never = new AbortController().signal;

for (const withGit of [true, false]) {
  describe(`the tools that look at the project, ${withGit ? "with" : "without"} Git`, () => {
    let root: string;
    let unsaved: SourceFile[];
    const write = (relative: string, content: string | Buffer) => {
      fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      fs.writeFileSync(path.join(root, relative), content);
    };
    const run = async (name: string, args: Record<string, unknown> = {}, limit = 20_000) => {
      const editor = {
        read: async (p: string) => unsaved.find((f) => f.path === p)?.content ?? fs.readFileSync(path.join(root, p), "utf8"),
        unsaved: () => unsaved,
      };
      return new Toolbox(root, editor).run({ id: "1", name, arguments: args }, limit, never);
    };
    const text = async (name: string, args: Record<string, unknown> = {}, limit?: number) => (await run(name, args, limit)).text;
    const commit = (message: string) => {
      execFileSync("git", ["add", "-A", "-f"], { cwd: root });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", message], { cwd: root });
    };

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-tools-"));
      unsaved = [];
      if (withGit) {
        execFileSync("git", ["init", "-q"], { cwd: root });
      }
      write("src/Orders.cs", "class Orders\r\n{\r\n    void Pay() {}\r\n}\r\n");
      write("src/ui/Window.cs", "// calls orders.pay(1)\n");
      write("package-lock.json", "{ \"pay(\": 1 }\n");
      write(".env", "PAY(=secret\n");
      write("appsettings.json", "{ \"pay(\": 1 }\n");
      write("logo.png", Buffer.from([0, 1, 2]));
      write("node_modules/x/index.js", "pay(\n");
      write(".gitignore", "node_modules/\n");
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it("lists the files, without what is ignored or may hold secrets", async () => {
      assert.equal(await text("list_files"), "5 files:\n.gitignore\nlogo.png\npackage-lock.json\nsrc/Orders.cs\nsrc/ui/Window.cs");
      assert.equal(await text("list_files", { folder: ".\\src\\ui\\" }), "1 files:\nsrc/ui/Window.cs");
      assert.equal(await text("list_files", { contains: "ORDER" }), "1 files:\nsrc/Orders.cs");
      assert.match(await text("list_files", { folder: "nope" }), /^Error: there is no folder nope/);
    });

    it("searches plain text, in what is not saved too", async () => {
      assert.equal(await text("search_code", { query: "pay(" }), "2 matches:\nsrc/Orders.cs:3:     void Pay() {}\nsrc/ui/Window.cs:1: // calls orders.pay(1)");
      unsaved = [{ path: "src/Orders.cs", content: "class Orders\n// nothing here\n" }];
      assert.equal(await text("search_code", { query: "pay(" }), "1 matches:\nsrc/ui/Window.cs:1: // calls orders.pay(1)");
      assert.equal(await text("search_code", { query: "nothing HERE", folder: "src" }), "1 matches:\nsrc/Orders.cs:2: // nothing here");
      assert.equal(await text("search_code", { query: "--open-files-in-pager=x" }), 'Nothing contains "--open-files-in-pager=x".');
      assert.match(await text("search_code"), /"query" is missing/);
    });

    it("searches a regular expression, in some files and with the lines around", async () => {
      assert.equal(await text("search_code", { query: "(void|orders\\.)\\s*pay\\(", regex: true }), "2 matches:\nsrc/Orders.cs:3:     void Pay() {}\nsrc/ui/Window.cs:1: // calls orders.pay(1)");
      assert.equal(await text("search_code", { query: "pay\\((?:\\d)\\)", regex: true }), "1 matches:\nsrc/ui/Window.cs:1: // calls orders.pay(1)");
      unsaved = [{ path: "src/ui/Window.cs", content: "// a\n// b22\n// c\n" }];
      assert.equal(await text("search_code", { query: "b[\\d]+$", regex: true, context: 1 }), "1 matches:\nsrc/ui/Window.cs:\n1- // a\n2: // b22\n3- // c");
      assert.match(await text("search_code", { query: "pay\\(\\d", regex: true }), /^Nothing contains/, "what is saved is old");
      assert.equal(await text("search_code", { query: "pay(", files: "src/*.cs" }), "1 matches:\nsrc/Orders.cs:3:     void Pay() {}");
      assert.match(await text("search_code", { query: "(", regex: true }), /^Error: git grep/);
      assert.match(await text("search_code", { query: "a", files: "{" }), /^Error: "files" cannot be understood/);
    });

    it("says what a file has", async () => {
      assert.equal(await text("file_outline", { path: "src/orders.cs" }), "src/Orders.cs, 5 lines:\n1: class Orders");
      assert.match(await text("file_outline", { path: ".env" }), /may hold secrets/);
    });

    it("reads a file whole, so it can be changed, or some lines", async () => {
      const whole = await run("read_file", { path: "SRC/orders.cs" });
      assert.equal(whole.text, "=== FILE: src/Orders.cs ===\nclass Orders\n{\n    void Pay() {}\n}\n=== END FILE ===");
      assert.equal(whole.opened?.path, "src/Orders.cs");
      const part = await run("read_file", { path: "src/Orders.cs", start_line: 2, end_line: 3 });
      assert.match(part.text, /lines 2-3 of 5.*\n2: \{\n3: {5}void Pay\(\) \{\}$/);
      assert.equal(part.opened, undefined);
      write("src/Long.cs", "// line\n".repeat(1000));
      const long = await run("read_file", { path: "src/Long.cs" }, 2000);
      assert.match(long.text, /It does not fit whole/);
      assert.ok(long.text.length <= 2000 && !long.opened);
    });

    it("never gives secrets, nor anything outside the project", async () => {
      write("src/key.txt", "-----BEGIN RSA PRIVATE KEY-----\nabc\n");
      for (const name of [".env", "./.env", "src/../.env", "appsettings.json", "../other.txt", path.join(os.tmpdir(), "x.txt"), ".git/config", "node_modules/x/index.js", "logo.png", "src/key.txt"]) {
        const result = await run("read_file", { path: name });
        assert.match(result.text, /^Error: /, name);
        assert.equal(result.opened, undefined, name);
      }
      assert.match(await text("read_file", { path: "lib/Orders.cs" }), /Perhaps: src\/Orders\.cs/);
      assert.match(await text("constructor"), /there is no tool/);
    });

    if (withGit) {
      it("tells the history and what changed, without the secrets", async () => {
        commit("First");
        write("src/ui/Window.cs", "// new\n");
        write(".env", "PAY=other\n");
        assert.match(await text("git_history"), /^[0-9a-f]+ \d{4}-\d\d-\d\d First$/);
        assert.match(await text("git_history", { path: "src/ui/" }), /First$/);
        const changes = await text("git_changes");
        assert.match(changes, /\+\/\/ new/);
        assert.doesNotMatch(changes, /PAY=/);
        assert.match(changes, /1 file\(s\) that may hold secrets/);
        const [hash] = (await text("git_history")).split(" ");
        const first = await text("git_changes", { commit: hash });
        assert.match(first, /First[^]*\+class Orders/);
        assert.doesNotMatch(first, /secret$/m);
        assert.match(await text("git_changes", { commit: "--output=x" }), /^Error: give the hash/);
      });
    } else {
      it("has no Git tools", async () => assert.match(await text("git_history"), /there is no tool/));
    }
  });
}

describe("the conversation with a model that uses tools", () => {
  const call = (id: string, name = "read_file", args = {}): ToolCall => ({ id, name, arguments: { n: id, ...args } });
  const file = { path: "a.cs", content: "a\n" };
  const tools = (changes: Partial<Tools> = {}): Tools => ({
    names: ["read_file"], limit: 100_000, onCall: () => undefined, run: async () => ({ text: "found", opened: file }), ...changes,
  });

  it("sends what was found until there is an answer, and adds up the tokens", async () => {
    const sent: ToolUse[] = [];
    const seen: string[] = [];
    const { reply, tokens, opened } = await askWithTools(async (use) => {
      sent.push(structuredClone(use));
      return sent.length < 3 ? { tokens: 10, text: "hm", calls: [call(`c${sent.length}`), call("again")] } : { tokens: 10, calls: [] };
    }, tools({ onCall: (c) => seen.push(c.id) }), never);
    assert.deepEqual([reply.calls, tokens, opened], [[], 30, [file]]);
    assert.deepEqual(sent.map((s) => s.steps?.length), [0, 1, 2]);
    assert.deepEqual(sent[1].steps![0].results, [{ id: "c1", text: "found" }, { id: "again", text: "found" }]);
    assert.match(sent[2].steps![1].results[1].text, /already asked/);
    assert.deepEqual(seen, ["c1", "again", "c2"]);
    assert.deepEqual(sent[1].opened, [file]);
  });

  it("makes it answer when it has looked for long or found too much", async () => {
    for (const [limit, found, rounds] of [[1e6, "x", MAX_ROUNDS], [5000, "x".repeat(4000), 2]] as const) {
      const last: unknown[] = [];
      await askWithTools(async (use) => (last.push(use.last), { tokens: 1, calls: [call(`c${last.length}`)] }), tools({ limit, run: async () => ({ text: found }) }), never);
      assert.equal(last.length, rounds);
      assert.deepEqual([last.at(-1), last.at(-2)], [true, false]);
    }
  });

  it("stops when it is cancelled, and without tools it asks once", async () => {
    const cancel = new AbortController();
    const box = new Toolbox(os.tmpdir(), { read: async () => undefined, unsaved: () => [] }, false);
    box.tools.read_file = async () => {
      cancel.abort();
      throw new Error("stopped");
    };
    await assert.rejects(askWithTools(async () => ({ tokens: 1, calls: [call("1")] }), tools({ run: (c, limit, signal) => box.run(c, limit, signal) }), cancel.signal), CancelledError);
    const uses: ToolUse[] = [];
    await askWithTools(async (use) => (uses.push(use), { tokens: 1 }), undefined, never);
    assert.deepEqual(uses, [{}]);
  });

  it("a file it read is measured against what it had", () => {
    const conversation = new ProposalConversation("edit", [], undefined);
    conversation.open([file]);
    conversation.accept("x", { summary: "", tokens: 0, changes: [{ path: "a.cs", action: "modify", content: "b\n", diff: "" }] });
    assert.deepEqual(conversation.changes.map((c) => [c.action, c.baseline]), [["modify", "a\n"]]);
  });
});

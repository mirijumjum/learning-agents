import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { duration } from "../core/duration";
import type { GuideRequest } from "../core/models";
import { readRepository, type WritePart } from "../core/guideReading";
import {
  MAX_GUIDE_TEXT, OVERVIEW, areaFile, estimate, guideText, listRepository, loadIndex, packReads, planReading, speedOf, splitAreas,
} from "../core/projectGuide";
import { gitDiff } from "../core/workspace";

const speed = speedOf("palantir");
const options = { readLimit: 4000, demo: false };
const quiet = () => undefined;
const never = new AbortController().signal;

describe("project guide", () => {
  let root: string;
  let asked: GuideRequest[];
  const write = (relative: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), content);
  };
  const writer: WritePart = async (request) => {
    asked.push(request);
    return { text: `Notes of ${request.name}: ${request.files.map((f) => f.path).join(", ")}`, tokens: 100 };
  };
  const read = async (signal = never, part = writer) => readRepository(await planReading(root, options), speed, part, quiet, signal);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "devfactory-guide-"));
    asked = [];
    execFileSync("git", ["init", "-q"], { cwd: root });
    write("README.md", "# Ducks\n");
    write("src/api/orders.cs", `class Orders {}\n${"// order\n".repeat(300)}`);
    write("src/ui/window.cs", `class Window {}\n${"// window\n".repeat(300)}`);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("reads what Git does not ignore, without secrets, generated files or binaries", async () => {
    write(".gitignore", "ignored/\n");
    write("ignored/x.cs", "x");
    write(".env", "PASSWORD=1");
    write("src/appsettings.json", "{}");
    write("package-lock.json", "{}");
    write("logo.png", Buffer.from([1, 0, 2]));
    write("manual.pdf", "%PDF-1.7 looks like text");
    write(OVERVIEW, "old");
    const { files, skipped } = await listRepository(root);
    assert.deepEqual(files.map((f) => f.path), [".gitignore", "README.md", "src/api/orders.cs", "src/ui/window.cs"]);
    assert.deepEqual(skipped, { secrets: [".env", "src/appsettings.json"], generated: 1, other: 2 });
  });

  it("works without Git", async () => {
    fs.rmSync(path.join(root, ".git"), { recursive: true, force: true });
    write("node_modules/x/index.js", "x");
    assert.deepEqual((await listRepository(root)).files.map((f) => f.path), ["README.md", "src/api/orders.cs", "src/ui/window.cs"]);
  });

  it("makes an area of each folder that fits, and keeps small folders with their parent", () => {
    const file = (name: string, size: number) => ({ path: name, size });
    const areas = splitAreas([file("a.md", 10), file("big/one/x", 900), file("big/two/y", 900), file("mid/z", 500), file("tiny/t", 20)], 1000);
    assert.deepEqual(areas, [
      { folder: "", paths: ["a.md", "tiny/t"] },
      { folder: "big/one", paths: ["big/one/x"] },
      { folder: "big/two", paths: ["big/two/y"] },
      { folder: "mid", paths: ["mid/z"] },
    ]);
  });

  it("never sends more than the limit, nor a file twice in a request, and loses nothing", () => {
    const long = Array.from({ length: 900 }, (_, i) => `line ${i}`).join("\n");
    const many = Array.from({ length: 130 }, (_, i) => ({ path: `f${i}`, content: "x" }));
    const reads = packReads([{ path: "long.txt", content: long }, { path: "one-line.txt", content: "y".repeat(9000) }, ...many], 4000);
    for (const files of reads) {
      assert.ok(files.length <= 60);
      assert.ok(files.reduce((sum, f) => sum + f.path.length + f.content.length, 0) <= 4000);
      assert.equal(new Set(files.map((f) => f.path)).size, files.length);
    }
    const whole = (name: string) => reads.flat().filter((f) => f.path === name).map((f) => f.content.replace(/^\(part .*\)\n/, "")).join("");
    assert.equal(whole("long.txt"), long);
    assert.equal(whole("one-line.txt"), "y".repeat(9000));
  });

  it("writes the guide, and then only reads what changed", async () => {
    const outcome = await read();
    assert.equal(outcome.tokens, asked.length * 100);
    assert.deepEqual(asked.map((r) => r.part).sort(), ["area", "area", "area", "overview"]);
    assert.match(asked.at(-1)!.files[0].content, /Notes of src\/api/);
    assert.match(fs.readFileSync(path.join(root, OVERVIEW), "utf8"), /^<!-- Written by Patogramer/);
    assert.equal(loadIndex(root)!.complete, true);
    assert.equal((await planReading(root, options)).upToDate, true);

    write("src/ui/window.cs", `class Window { int Size; }\n${"// window\n".repeat(300)}`);
    const plan = await planReading(root, options);
    assert.deepEqual(plan.pending.map((a) => a.folder), ["src/ui"]);

    fs.rmSync(path.join(root, "src/ui"), { recursive: true });
    write("lib/big.cs", "// big\n".repeat(450));
    await read();
    assert.equal(fs.existsSync(path.join(root, areaFile("src/ui"))), false, "the notes of what is gone go too");
  });

  it("goes on from where it was cancelled or failed", async () => {
    const abort = new AbortController();
    await assert.rejects(read(abort.signal, async (request, signal) => {
      if (asked.length === 1) {
        abort.abort();
      }
      signal.throwIfAborted();
      return writer(request, signal);
    }));
    assert.equal(loadIndex(root)!.complete, false);
    assert.equal(loadIndex(root)!.areas.length, 1);
    assert.equal((await planReading(root, options)).pending.length, 2);
    await assert.rejects(read(never, async () => { throw new Error("no model"); }), /no model/);
    await read();
    assert.equal((await planReading(root, options)).upToDate, true);
  });

  it("says what it takes before, and learns from what it really took", async () => {
    const plan = await planReading(root, options);
    assert.equal(asked.length, 0, "nothing is sent to estimate");
    const first = estimate(plan, speed);
    assert.ok(first.tokens > 2500 && first.secondsFrom < first.secondsTo);
    let clock = 0;
    const outcome = await readRepository(plan, speed, writer, () => (clock += 60_000), never, () => clock);
    const next = estimate(plan, speed, outcome.measured);
    assert.equal(next.secondsFrom, next.secondsTo);
    assert.ok(Math.abs(next.secondsTo - outcome.seconds) < 1);
    assert.ok(Math.abs(next.tokens - outcome.tokens) < 1);
  });

  it("does not send a private key hidden in a file with an innocent name", async () => {
    write("src/api/notes.txt", "-----BEGIN RSA PRIVATE KEY-----\nabc\n");
    await read();
    assert.ok(!asked.some((r) => r.files.some((f) => f.content.includes("PRIVATE KEY"))));
  });

  it("does not send what turns out not to be text", async () => {
    write("src/api/data.xyz", Buffer.concat([Buffer.from("header\n"), Buffer.alloc(400, 0xe9)]));
    write("src/api/latin1.cs", Buffer.from(`// Se\u00f1al\n${"// text\n".repeat(20)}`, "latin1"));
    await read();
    const sent = asked.flatMap((r) => r.files.map((f) => f.path));
    assert.ok(!sent.includes("src/api/data.xyz") && sent.includes("src/api/latin1.cs"));
  });

  it("does not follow what a tampered index says", async () => {
    await read();
    const file = path.join(root, ".patogramer/index.json");
    const index = JSON.parse(fs.readFileSync(file, "utf8"));
    write("precious.md", "keep me");
    index.areas.push({ folder: "../../precious", fingerprint: "x", files: [] });
    fs.writeFileSync(file, JSON.stringify(index));
    assert.ok(!loadIndex(root)!.areas.some((a) => a.folder.includes("..")));
    await read();
    assert.equal(fs.readFileSync(path.join(root, "precious.md"), "utf8"), "keep me");
  });

  it("does not mix the demo's examples with real notes", async () => {
    await readRepository(await planReading(root, { ...options, demo: true }), speed, async () => ({ text: "example", tokens: 0 }), quiet, never);
    const plan = await planReading(root, options);
    assert.equal(plan.pending.length, plan.areas.length);
  });

  it("sends with a message the overview, the area of its files and those about what is asked", async () => {
    await read();
    const index = loadIndex(root)!;
    const about = (question: string, files: string[]) => guideText(root, index, question, files);
    assert.match(about("why?", []), /# devfactory-guide-/);
    assert.doesNotMatch(about("why?", []), /Notes of src\/ui/);
    assert.match(about("why?", ["src/ui/window.cs"]), /Notes of src\/ui/);
    assert.match(about("Where are the orders kept?", []), /Notes of src\/api/);
    write(OVERVIEW, "x".repeat(50_000));
    write(areaFile("src/ui"), "y".repeat(50_000));
    assert.ok(about("why?", ["src/ui/window.cs"]).length <= MAX_GUIDE_TEXT + 100);
  });

  it("is not part of the changes to review", async () => {
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x"], { cwd: root });
    await read();
    assert.equal(await gitDiff(root), "");
  });

  it("says durations as people do", () => {
    assert.deepEqual([3, 42, 58, 720, 3600, 7900].map(duration), ["5 s", "45 s", "1 min", "12 min", "1 h", "2 h 10 min"]);
  });
});

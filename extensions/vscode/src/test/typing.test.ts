// The suggestions while typing, and what helps to decide on the changes: risk, usual cost, habits and related tests.
import assert from "node:assert/strict";
import test from "node:test";
import { Corrected, keepCorrected, lessonIn, lessonKey } from "../core/corrections";
import { DemoClient } from "../core/demo";
import { DoneTask, addDone, estimate } from "../core/estimate";
import { RecentEdits } from "../core/recentEdits";
import { relatedTests } from "../core/relatedTests";
import { byRisk } from "../core/risk";
import { bestSnippets } from "../core/snippets";
import { SuggestionDays, Suggestions } from "../core/suggestions";

const MINUTE = 60_000;

test("the piece of each file that shares names with the code goes with it", () => {
  const filler = Array.from({ length: 80 }, (_, i) => `const other${i} = ${i};`).join("\n");
  const found = bestSnippets("const cart = new ShoppingCart();\ncart.applyDiscount(", [
    { path: "none.ts", content: filler },
    { path: "cart.ts", content: `${filler}\nexport class ShoppingCart {\n  applyDiscount(rate: number) {}\n}\n` },
  ]);
  assert.deepEqual(found.map((s) => s.path), ["cart.ts"]);
  assert.match(found[0].text, /applyDiscount\(rate/);
  assert.ok(found[0].text.length <= 1800);
  assert.deepEqual(bestSnippets("return this;", [{ path: "a.ts", content: "return this;" }]), []);
});

test("the latest edits are known, the nearest to the cursor last", () => {
  const edits = new RecentEdits();
  edits.seen("a", "one\ntwo\nthree\nfour\n", 0);
  edits.seen("b", "x\n", 0);
  edits.changed("b", "y\n", MINUTE);
  edits.changed("a", "ONE\r\ntwo\r\nthree\r\nFOUR\r\n", MINUTE);
  assert.deepEqual(edits.list("a", 0, MINUTE), [{ path: "b", before: "x", after: "y" }, { path: "a", before: "four", after: "FOUR" }, { path: "a", before: "one", after: "ONE" }]);
  assert.equal(edits.list("a", 3, MINUTE).at(-1)!.after, "FOUR");
  assert.deepEqual(edits.list("a", 0, 10 * MINUTE), []); // long ago
  edits.changed("a", "ONE\ntwo\n3\nFOUR\n", 10 * MINUTE);
  assert.deepEqual(edits.list("a", 0, 10 * MINUTE).map((e) => e.after), ["3"]);
  edits.forget("a");
  edits.seen("a", "from Git\n", 10 * MINUTE);
  assert.deepEqual(edits.list("a", 0, 10 * MINUTE), []);
  edits.changed("a", `${"pasted\n".repeat(50)}`, 10 * MINUTE);
  assert.deepEqual(edits.list("a", 0, 10 * MINUTE), []);
});

test("suggestions are counted by day, and can be paused", () => {
  let saved: SuggestionDays | undefined;
  const log = new Suggestions(() => saved, (days) => (saved = days));
  const today = new Date(2026, 11, 28, 10);
  log.count("shown", 1, new Date(2026, 9, 1));
  log.count("shown", 3, new Date(2026, 11, 22));
  log.count("shown", 9, new Date(2026, 11, 21));
  log.count("shown", 1, today);
  log.count("accepted", 1, today);
  log.count("tokens", 0, today);
  assert.deepEqual(log.week(today), { shown: 4, accepted: 1, nextShown: 0, nextAccepted: 0, tokens: 0 });
  assert.deepEqual(Object.keys(saved!).sort(), ["2026-12-21", "2026-12-22", "2026-12-28"]);
  assert.equal(log.paused(0), undefined);
  log.pause(true, 0);
  assert.equal(log.paused(MINUTE), 60 * MINUTE);
  assert.equal(log.paused(61 * MINUTE), undefined);
});

test("the demo suggests the next place of a word that was changed", async () => {
  const demo = new DemoClient(0);
  const text = "f(cost)\nprice + 1\nprices\nprice";
  const edits = [{ path: "a", before: "f(price)", after: "f(cost)" }];
  assert.deepEqual(await demo.nextEdit({ path: "a", text, line: 0, edits }), { line: 1, old: ["price + 1"], new: ["cost + 1"], tokens: 0 });
  assert.equal((await demo.nextEdit({ path: "a", text, line: 2, edits })).line, 3);
  assert.equal((await demo.nextEdit({ path: "a", text: "cost", line: 0, edits })).old, null);
});

test("the tests of a change are found", async () => {
  const files = ["src/cart.ts", "src/vat.ts", "src/index.ts", "src/alone.ts", "test/cart.test.ts", "test/shop.test.ts", "test/index.test.ts"];
  const read = (path: string) => (path === "test/shop.test.ts" ? "import { vat } from '../src/vat';" : "alone_ness");
  assert.deepEqual(await relatedTests(["src/cart.ts"], files, read), ["test/cart.test.ts"]);
  assert.deepEqual(await relatedTests(["src/vat.ts", "README.md", "test/cart.test.ts"], files, read), ["test/cart.test.ts", "test/shop.test.ts"]);
  assert.deepEqual(await relatedTests(["src/index.ts"], files, read), ["test/index.test.ts"]);
  assert.deepEqual(await relatedTests(["src/cart.ts", "src/alone.ts"], files, read), []); // one has none: all of them
});

test("delicate changes go first and trivial ones last", () => {
  const change = (name: string, level: "high" | "normal" | "low") => ({ name, risk: { level } });
  assert.deepEqual(byRisk([change("a", "low"), change("b", "normal"), change("c", "high"), change("d", "normal")]).map((c) => c.name), ["c", "b", "d", "a"]);
});

test("what a task usually takes comes from those of the same level", () => {
  let done: DoneTask[] = [];
  for (const tokens of [100, 5000, 200]) {
    assert.equal(estimate(done, "quick"), undefined);
    done = addDone(done, { level: "quick", tokens, seconds: tokens / 10 });
  }
  done = addDone(done, { level: "quick", tokens: 300, seconds: 30 });
  done = addDone(done, { level: "thorough", tokens: 9_000_000, seconds: 1 });
  assert.deepEqual(estimate(done, "quick"), { tasks: 4, tokens: [100, 5000], seconds: [10, 500] });
  done = addDone(done, { level: "quick", tokens: 250, seconds: 25 });
  assert.deepEqual(estimate(done, "quick")!.tokens, [200, 300]); // the very long one no longer counts
  for (let i = 0; i < 100; i++) {
    done = addDone(done, { level: "quick", tokens: 1, seconds: 1 });
  }
  assert.equal(done.length, 60);
});

test("what is always corrected is offered as a rule, once", () => {
  const found = [{ from: "var", to: "int" }];
  const one = (proposal: string, path: string): Corrected => ({ proposal, path, found });
  let all = [one("1", "a"), one("1", "b"), one("1", "c")];
  assert.equal(lessonIn(all, []), undefined); // the same day of work
  all = keepCorrected(all, one("2", "a"));
  assert.deepEqual(lessonIn(all, []), { from: "var", to: "int", times: 4 });
  assert.equal(lessonIn(all, [lessonKey(found[0])]), undefined);
  assert.equal(lessonIn([...all, { proposal: "3", path: "a", found: [{ from: "int", to: "var" }] }], []), undefined);
  assert.equal(keepCorrected(all, { proposal: "2", path: "a", found: [] }).length, 3);
});

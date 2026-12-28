// The suggestions while typing, and what helps to decide on the changes: risk, usual cost, habits and related tests.
import assert from "node:assert/strict";
import test from "node:test";
import { Corrected, correctionsIn, keepCorrected, lessonIn, lessonKey } from "../core/corrections";
import { DemoClient } from "../core/demo";
import { DoneTask, addDone, estimate } from "../core/estimate";
import { RecentEdits } from "../core/recentEdits";
import { isTestFile, narrowCheck, relatedTests } from "../core/relatedTests";
import { byRisk, riskOf } from "../core/risk";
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

test("tests are known by their name, and those of a change are found", async () => {
  for (const path of ["src/CartTests.cs", "tests/test_cart.py", "cart.test.ts", "cart_test.go", "TestCart.java", "tests/Cart.cs", "a/__tests__/cart.js"]) {
    assert.ok(isTestFile(path), path);
  }
  for (const path of ["src/latest.ts", "src/Contest.cs", "tests/data.json", "tests/__init__.py", "src/attestation.py"]) {
    assert.ok(!isTestFile(path), path);
  }
  const files = ["src/cart.ts", "src/vat.ts", "src/index.ts", "src/alone.ts", "test/cart.test.ts", "test/shop.test.ts", "test/index.test.ts"];
  const read = (path: string) => (path === "test/shop.test.ts" ? "import { vat } from '../src/vat';" : "alone_ness");
  assert.deepEqual(await relatedTests(["src/cart.ts"], files, read), ["test/cart.test.ts"]);
  assert.deepEqual(await relatedTests(["src/vat.ts", "README.md", "test/cart.test.ts"], files, read), ["test/cart.test.ts", "test/shop.test.ts"]);
  assert.deepEqual(await relatedTests(["src/index.ts"], files, read), ["test/index.test.ts"]);
  assert.deepEqual(await relatedTests(["src/cart.ts", "src/alone.ts"], files, read), []); // one has none: all of them
});

test("the check runs only some tests, when it is known how", () => {
  assert.equal(narrowCheck("dotnet test", ["t/CartTests.cs", "t/VatTests.cs"]), 'dotnet test --filter "FullyQualifiedName~CartTests|FullyQualifiedName~VatTests"');
  assert.equal(narrowCheck("python -m pytest -q", ["tests/test_a.py"]), "python -m pytest -q tests/test_a.py");
  assert.equal(narrowCheck("go test ./...", ["a/x_test.go", "a/y_test.go"]), "go test ./a");
  assert.equal(narrowCheck("npm test", ["a.test.ts"], "jest --ci"), "npm test -- a.test.ts");
  assert.equal(narrowCheck("mvn -q test", ["src/CartTest.java"]), "mvn -q test -Dtest=CartTest -DfailIfNoTests=false -Dsurefire.failIfNoSpecifiedTests=false");
  for (const [command, tests, script] of [
    ["npm test", ["a.test.ts"], "node --test out/*.js"], ["dotnet build", ["ATests.cs"]], ["dotnet test --filter X", ["ATests.cs"]], ["python -m pytest tests/unit", ["test_a.py"]],
    ["dotnet test", []], ["python -m pytest", ["a & b/test_a.py"]], ["python -m pytest", ["-p/test_a.py"]], ["python -m pytest && x", ["test_a.py"]],
  ] as Array<[string, string[], string?]>) {
    assert.equal(narrowCheck(command, tests, script), undefined, command);
  }
});

test("delicate changes go first and trivial ones last, and it says why", () => {
  const risk = (path: string, before: string | undefined, after: string | undefined) => riskOf(path, after === undefined ? "delete" : before === undefined ? "create" : "modify", before, after);
  assert.deepEqual(risk("src/LoginService.cs", "a", "b"), { level: "high", reason: "security" });
  assert.deepEqual(risk("src/a.cs", "x\n", 'x\ndb.Run("DROP TABLE users");\n'), { level: "high", reason: "data" });
  assert.deepEqual(risk("src/a.cs", "x\nvar price = 1;\n", "x\nvar price = 2;\n"), { level: "high", reason: "money" });
  assert.deepEqual(risk("src/a.cs", "var price = 1;\nx\n", "var price = 1;\ny\n"), { level: "normal" }); // the price did not change
  assert.deepEqual(risk("src/a.cs", "x\n", "x\n// the password\n"), { level: "low", reason: "comments" });
  assert.deepEqual(risk("src/author.ts", "a", "b"), { level: "normal" });
  assert.deepEqual(risk("src/a.cs", "x", undefined), { level: "high", reason: "deleted" });
  assert.deepEqual(risk("package.json", "{}", "{ }"), { level: "high", reason: "settings" });
  assert.deepEqual(risk("docs/login.md", "a", "b"), { level: "low", reason: "docs" });
  assert.deepEqual(risk("tests/LoginTests.cs", "a", "b"), { level: "low", reason: "tests" });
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
  assert.deepEqual(correctionsIn("a\n", "a\nvar total = 1;\nvar b = 2;\n", "a\r\nint total = 1;\r\nvar b = 2;\r\n"), [{ from: "var", to: "int" }]);
  assert.deepEqual(correctionsIn("var old = 1;\n", "var old = 1;\nx\n", "int old = 1;\nx\n"), []); // it did not write that line
  assert.deepEqual(correctionsIn("", "var a = 1;\n", "var a = 2;\n"), []); // only a number
  assert.deepEqual(correctionsIn("", "foo();\n", "bar.baz(1);\nother();\n"), []); // written again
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

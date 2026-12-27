import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { DemoClient } from "../core/demo";
import { ChatHistory } from "../core/history";
import type { TeamItem, UsageReport } from "../core/models";
import { FileStore } from "../core/savedRuns";
import { cleanName, commandsFor, expandCommand } from "../core/team";
import { dayRange, thisMonth, usageCsv } from "../core/usage";

const item = (more: Partial<TeamItem>): TeamItem => ({ kind: "command", name: "endpoint", text: "Add {input}", project: "", mode: "agent", author: "a", updated: "", editable: true, ...more });

test("a command of the team stands for its message, with what was typed in its place", () => {
  const items = [item({}), item({ name: "check", text: "Look for secrets", mode: "ask" }), item({ kind: "rule", name: "rule" })];
  assert.deepEqual(expandCommand("/endpoint the orders $&", items), { mode: "agent", text: "Add the orders $&" });
  assert.deepEqual(expandCommand("/check  in src ", items), { mode: "ask", text: "Look for secrets\n\nin src" });
  assert.deepEqual(expandCommand("/check", items), { mode: "ask", text: "Look for secrets" });
  for (const text of ["/other x", "/rule", "/api/orders fails", "see /check"]) {
    assert.equal(expandCommand(text, items), undefined, text);
  }
});

test("the commands of another project are not offered, and names are cleaned", () => {
  const items = [item({}), item({ name: "b", project: "Shop" }), item({ name: "c", project: "other" }), item({ kind: "rule" })];
  assert.deepEqual(commandsFor(items, "shop").map((i) => i.name), ["endpoint", "b"]);
  assert.equal(cleanName("  Gestión de Errores! "), "gestion-de-errores");
});

test("what was being done is read again after closing, and the old is deleted", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-store-"));
  const store = new FileStore<{ n: number }>(folder);
  for (let n = 1; n <= 3; n++) {
    store.save(`e${n}`, { n });
    fs.utimesSync(path.join(folder, `e${n}.json`), n, Date.now() / 1000 - (3 - n) * 60);
  }
  const again = new FileStore<{ n: number }>(folder, 2);
  assert.equal(again.has("e1"), false);
  assert.deepEqual(again.load("e3"), { n: 3 });
  again.remove("e3");
  assert.deepEqual(fs.readdirSync(folder), ["e2.json"]);
  fs.writeFileSync(path.join(folder, "e2.json"), "{half");
  assert.equal(again.load("e2"), undefined);
  fs.rmSync(folder, { recursive: true });
});

test("the usage goes to a spreadsheet, with no formulas in it", () => {
  const usage = { messages: 1, tokens: 5, kinds: [{ kind: "ask", messages: 1, tokens: 5 }], days: [] };
  const report: UsageReport = { ...usage, from: "", to: "", users: [{ ...usage, user: "=x\"@example.com", last: "" }] };
  assert.equal(usageCsv(report), "user,kind,messages,tokens\n\"'=x\"\"@example.com\",ask,1,5\n");
  assert.deepEqual(dayRange("2026-02-01", "2026-01-01"), { from: "2026-01-01", to: "2026-02-01" });
  assert.equal(dayRange("x", "2026-01-01"), undefined);
  assert.deepEqual(thisMonth(new Date(2026, 1, 9)), { from: "2026-02-01", to: "2026-02-09" });
});

test("each conversation adds up its tokens, and they are kept", () => {
  let saved: unknown;
  const history = new ChatHistory(undefined, (data) => (saved = structuredClone(data)));
  history.add({ role: "user", mode: "ask", text: "x", files: [] });
  history.spend(history.current.id, 10);
  history.spend(history.current.id, 5);
  assert.equal(new ChatHistory(saved, () => undefined).current.tokens, 15);
});

test("the demo has a team, with rules, commands and usage", async () => {
  const demo = new DemoClient(0);
  await demo.saveTeamItem({ kind: "rule", name: "mine", text: "x", project: "", mode: "" }, true);
  await assert.rejects(demo.saveTeamItem({ kind: "rule", name: "mine", text: "y", project: "", mode: "" }, true), /already/);
  await demo.deleteTeamItem("rule", "tests");
  assert.deepEqual((await demo.team()).items.map((i) => i.name), ["new-endpoint", "mine"]);
  const report = await demo.usage("2026-01-01", "2026-01-31", true);
  assert.equal(report.users!.reduce((sum, u) => sum + u.tokens, 0), report.tokens);
  assert.equal((await demo.usage("2026-01-01", "2026-01-31", false)).users, undefined);
});

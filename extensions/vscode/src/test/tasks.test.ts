import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Points, addPoint, runAt } from "../core/checkpoints";
import { changesText, fitExtras } from "../core/context";
import { DemoClient } from "../core/demo";
import { ChatHistory } from "../core/history";
import type { SavedRun } from "../core/savedRuns";
import type { WorkChange } from "../core/workCopy";

const DAY = new Date("2026-12-01T10:00:00Z");

describe("the tasks of the agent", () => {
  it("are apart from the chats, and an empty one is the list", () => {
    const history = new ChatHistory(undefined, () => undefined);
    history.add({ role: "user", mode: "ask", text: "Hello", files: [] }, DAY);
    const chat = history.current.id;
    history.newThread(DAY, true);
    assert.deepEqual([history.chats.length, history.agentTasks.length], [1, 0]);
    history.add({ role: "user", mode: "agent", text: "Do it", files: [] }, DAY);
    const task = history.current.id;
    assert.deepEqual(history.agentTasks.map((t) => t.title), ["Do it"]);
    history.newThread(DAY, true);
    assert.notEqual(history.current.id, task);
    history.switchToChat();
    assert.equal(history.current.id, chat);
  });

  it("are found in what older versions saved, by their first message", () => {
    const thread = (id: string, mode: string) => ({ id, title: id, created: "", updated: "", entries: [{ id: `${id}1`, time: "", role: "user", mode, text: "x", files: [] }] });
    const history = new ChatHistory({ version: 2, current: "a", threads: [thread("a", "ask"), thread("b", "agent"), thread("c", "job")] }, () => undefined);
    assert.deepEqual(history.chats.map((t) => t.id), ["a"]);
    assert.deepEqual(history.agentTasks.map((t) => t.id).sort(), ["b", "c"]);
  });

  it("keep as text what was said of the full tasks of the server", () => {
    const entries = [{ id: "1", time: "", role: "user", mode: "job", text: "x", files: [] }, { id: "2", time: "", role: "assistant", kind: "job", job: "j", prompt: "Make it" }];
    const history = new ChatHistory({ version: 2, current: "a", threads: [{ id: "a", title: "a", created: "", updated: "", agent: true, entries }] }, () => undefined);
    assert.deepEqual(history.all.map((e) => [e.role === "user" ? e.mode : e.kind, "text" in e && e.text]), [["agent", "x"], ["answer", "Make it"]]);
  });

  it("goes back to a step with the files, the plan and the steps of then", () => {
    const back: Points = { points: [], texts: {} };
    const change = (after: string): WorkChange[] => [{ path: "a.txt", action: "modify", before: "0", after }];
    assert.equal(addPoint(back, "first", 1, [], change("1")), true);
    assert.equal(addPoint(back, "looked only", 2, [], change("1")), false, "nothing changed");
    assert.equal(addPoint(back, "second", 3, [], change("2")), true);
    assert.deepEqual(Object.values(back.texts).sort(), ["0", "1", "2"], "each text is kept once");
    const run = { steps: [1, 2, 3], changes: change("2"), plan: [], reviewed: true, back } as unknown as SavedRun;
    const then = runAt(run, 0)!;
    assert.deepEqual([then.steps.length, then.changes[0].after, then.reviewed, then.back!.points.length], [1, "1", false, 1]);
    assert.equal(runAt(run, 5), undefined);
    assert.equal(back.points.length, 2, "what was saved stays");
  });
});

describe("what a message brings", () => {
  it("fits in the room there is", () => {
    assert.deepEqual(fitExtras(["a", "", "b"], 1000), ["a", "b"]);
    const [first, ...others] = fitExtras(["x".repeat(5000), "y"], 1000);
    assert.ok(first.length <= 1000 && others.length === 0);
    assert.match(changesText(""), /no uncommitted/);
    assert.match(changesText("x".repeat(20_000)), /cut here/);
  });

  it("has limits and suggestions in demo mode too", async () => {
    const demo = new DemoClient(0, 0);
    assert.match((await demo.complete({ path: "a.ts", before: "const x = 1;", after: "" })).text, /^ \/\/ Patogramer demo$/);
    await demo.setLimit("Luis@example.com", 10);
    await demo.setLimit(undefined, null);
    const report = await demo.usage("2026-12-01", "2026-12-02", true);
    assert.equal(report.limit, null);
    assert.ok(report.limits!.some((l) => l.user === "Luis@example.com" && l.tokens === 10));
  });
});

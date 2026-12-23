import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChatHistory, Entry, Saved, toMarkdown } from "../core/history";

const texts = (entries: readonly Entry[]) => entries.map((e) => (e.role === "user" ? e.text : e.kind === "note" || e.kind === "answer" ? e.text : e.kind));

describe("chat history", () => {
  it("keeps the messages in order, saves on every change and survives a reload", () => {
    let stored: Saved | undefined;
    const history = new ChatHistory(undefined, (data) => (stored = JSON.parse(JSON.stringify(data))));
    const question = history.add({ role: "user", mode: "ask", text: "What does Add do?", files: ["src/Calc.cs"] });
    history.add({ role: "assistant", kind: "answer", text: "It adds." });
    assert.equal(stored!.threads[0].entries.length, 2);
    assert.equal(history.find(question.id)?.role, "user");
    assert.equal(history.current.title, "What does Add do?");

    const reloaded = new ChatHistory(stored, () => undefined);
    assert.deepEqual(texts(reloaded.all), ["What does Add do?", "It adds."]);
    assert.match(reloaded.all[0].time, /^\d{4}-\d\d-\d\dT/);
  });

  it("keeps only the newest messages and ignores what is not a message", () => {
    let stored: Saved | undefined;
    const history = new ChatHistory({ version: 2, current: "x", threads: [{ id: "x", title: "", created: "", updated: "", entries: [{ nonsense: true }, null] }] }, (data) => (stored = data), 3);
    assert.equal(history.all.length, 0);
    for (let i = 0; i < 5; i++) {
      history.add({ role: "assistant", kind: "note", text: `n${i}` });
    }
    assert.deepEqual(texts(history.all), ["n2", "n3", "n4"]);
    history.clear();
    assert.equal(stored!.threads.length, 1);
    assert.equal(stored!.threads[0].entries.length, 0);
  });

  it("moves the single list of version 1 into a conversation", () => {
    const old = [
      { id: "a", time: "2026-01-01T10:00:00.000Z", role: "user", mode: "ask", text: "Old question", files: [] },
      { id: "b", time: "2026-01-01T10:00:01.000Z", role: "assistant", kind: "answer", text: "Old answer" },
    ];
    const history = new ChatHistory(old, () => undefined);
    assert.equal(history.list.length, 1);
    assert.equal(history.current.title, "Old question");
    assert.deepEqual(texts(history.all), ["Old question", "Old answer"]);
  });

  it("has several conversations: new, switch, rename, delete", () => {
    const history = new ChatHistory(undefined, () => undefined);
    const first = history.current.id;
    assert.equal(history.newThread().id, first, "an empty conversation is reused");
    history.add({ role: "user", mode: "fix", text: "Fix the parser", files: [] });
    const second = history.newThread(new Date(Date.now() + 1000));
    assert.notEqual(second.id, first);
    history.add({ role: "user", mode: "ask", text: "Explain the cache", files: [] }, new Date(Date.now() + 2000));
    assert.deepEqual(history.list.map((th) => th.title), ["Explain the cache", "Fix the parser"]);

    assert.ok(history.switchTo(first));
    assert.deepEqual(texts(history.all), ["Fix the parser"]);
    history.rename(first, "  Parser  ");
    history.add({ role: "user", mode: "ask", text: "And now?", files: [] });
    assert.equal(history.current.title, "Parser", "a name given by hand stays");

    const deleted = history.remove(first)!;
    assert.equal(history.current.id, second.id);
    assert.equal(history.list.length, 1);
    history.restore(deleted);
    assert.deepEqual([history.current.title, history.list.length], ["Parser", 2]);
    history.remove(first);
    history.remove(second.id);
    assert.deepEqual([history.all.length, history.list.length], [0, 1], "an empty chat is always left");
    history.restore(deleted);
    assert.deepEqual([history.current.id, history.list.length], [first, 1]);
  });

  it("searches every conversation, ignoring case and accents", () => {
    const history = new ChatHistory(undefined, () => undefined);
    history.add({ role: "user", mode: "ask", text: "¿Qué hace la Función de caché?", files: [] });
    history.newThread();
    history.add({ role: "assistant", kind: "check", command: "npm test", exitCode: 1, output: "TypeError in parser.ts" });
    assert.equal(history.search("funcion CACHE").length, 1);
    const [match] = history.search("parser typeerror");
    assert.equal(match.entry.role === "assistant" && match.entry.kind, "check");
    assert.match(match.snippet, /TypeError/);
    assert.deepEqual(history.search("   "), []);
  });

  it("updates an answer while it arrives and drops one that never did", () => {
    let saves = 0;
    const history = new ChatHistory(undefined, () => saves++);
    const entry = history.add({ role: "assistant", kind: "answer", text: "", streaming: true });
    const before = saves;
    history.update(entry.id, { text: "Hel" }, false);
    assert.equal(saves, before, "pieces are not saved one by one");
    history.update(entry.id, { text: "Hello", streaming: false });
    assert.equal(saves, before + 1);
    assert.deepEqual(texts(history.all), ["Hello"]);
    history.removeEntry(entry.id);
    assert.equal(history.all.length, 0);
  });

  it("exports a conversation as Markdown", () => {
    const history = new ChatHistory(undefined, () => undefined);
    history.add({ role: "user", mode: "edit", text: "Add logging", files: ["src/app.ts"] });
    history.add({ role: "assistant", kind: "proposal", summary: "Adds a logger.", conversation: 1, round: 1, files: [{ path: "src/app.ts", action: "modify", added: 3, removed: 1 }] });
    history.add({ role: "assistant", kind: "check", command: "npm test", exitCode: 0, output: "ok" });
    const markdown = toMarkdown(history.current, { you: "You", assistant: "Patogramer", untitled: "Untitled" });
    assert.match(markdown, /^# Add logging\n/);
    assert.match(markdown, /## You · \d{4}-\d\d-\d\d \d\d:\d\d\n\nAdd logging/);
    assert.match(markdown, /- `src\/app.ts` \(modify, \+3 −1\)/);
    assert.match(markdown, /`npm test` → 0\n\n```\nok\n```/);
  });
});

// Findings, the pages of the team and the managers, and the buttons that send a message.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { lenses, step, type Suite } from "./suite";

export async function pages(suite: Suite): Promise<void> {
  const { controller, state, folder, document, entries } = suite;
  await step("what a review found can be fixed from it, one by one or all", async () => {
    await controller.conversations.newConversation();
    const finding = (name: string) => ({ path: `src/${name}.cs`, line: 1, severity: "warning", message: `wrong in ${name}` });
    const { id } = controller.history.add({ role: "assistant", kind: "review", source: "x", summary: "x", findings: [finding("One"), finding("Two")], root: folder });
    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const propose = client.propose.bind(client);
    const sent: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    client.propose = (request: unknown, signal: AbortSignal) => (sent.push(request), propose(request, signal));
    try {
      await controller.handle({ type: "fixFindings", id, index: 1 });
      assert.deepEqual(sent[0].files.map((f: { path: string }) => f.path), ["src/Two.cs"]);
      assert.match(sent[0].instruction, /src\/Two\.cs:1 \(warning\): wrong in Two/);
      await controller.handle({ type: "fixFindings", id });
      assert.match(sent[1].instruction, /wrong in One/);
      assert.doesNotMatch(sent[1].instruction.split("found this")[1], /wrong in Two/);
      assert.deepEqual(state().history[0].asked, [1, 0]);
    } finally {
      delete client.propose;
      await controller.proposals.discardAll();
    }
  });

  await step("the rules and commands of the team, and the usage, have their pages", async () => {
    await controller.handle({ type: "page", page: "team" });
    assert.deepEqual(state().page.items.map((i: { name: string }) => i.name), ["tests", "new-endpoint"]);
    const saved = new Promise<string>((resolve) => controller.onDidPost((m) => resolve(m.type)));
    await controller.handle({ type: "saveTeam", kind: "command", name: "Say Hello", text: "Say hello to {input}", mode: "ask", here: true, isNew: true });
    assert.equal(await saved, "teamSaved");
    assert.deepEqual(state().commands.map((c: { name: string }) => c.name), ["new-endpoint", "say-hello"]);
    await controller.handle({ type: "saveTeam", kind: "command", name: "say-hello", text: "x", mode: "ask", here: false, isNew: true });
    assert.match(state().page.error, /already one/);
    await controller.handle({ type: "page", page: "usage" });
    assert.equal(state().page.report.users.length, 3);
    await controller.handle({ type: "usage", from: "2026-01-01", to: "2026-01-02", everybody: false });
    assert.equal(state().page.report.users, undefined);
    assert.equal(state().page.report.to, "2026-01-02");
    await controller.handle({ type: "page", page: "" });
    assert.equal(state().page, undefined);

    await controller.conversations.newConversation();
    await controller.tabs.setMode("edit");
    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const stream = client.askStream.bind(client);
    const asked: string[] = [];
    client.askStream = (request: { question: string }, ...more: unknown[]) => (asked.push(request.question), stream(request, ...more));
    try {
      await controller.messenger.run("/say-hello the ducks");
    } finally {
      delete client.askStream;
    }
    assert.match(asked[0], /^Say hello to the ducks/);
    assert.deepEqual([entries()[0].mode, entries()[0].text, state().mode], ["ask", "/say-hello the ducks", "edit"]);
  });

  await step("an answer is rated, and the model and the notice of a new version are chosen in the panel", async () => {
    await controller.conversations.newConversation();
    await controller.messenger.run("What does it do?", undefined, "ask");
    const answer = () => entries().at(-1)!;
    const count = async () => (await controller.connection.client!.usage("2026-01-01", "2026-01-02", true)).ratings!.find((r) => r.kind === "ask")!;
    const before = await count();
    await controller.handle({ type: "rate", id: answer().id, good: false });
    assert.equal(state().rates && answer().rating, false);
    await controller.handle({ type: "rate", id: answer().id, good: true });
    assert.deepEqual(await count(), { ...before, good: before.good + 1 });
    await controller.handle({ type: "rate", id: answer().id, good: true });
    assert.equal(answer().rating, undefined, "the same one again takes it back");
    assert.deepEqual(await count(), before);
    await controller.handle({ type: "rate", id: entries()[0].id, good: true });
    assert.equal(entries()[0].rating, undefined, "only the answers");

    assert.deepEqual([state().model.available, state().model.chosen], [true, "strong"]);
    await controller.handle({ type: "setting", name: "model", value: "fast" });
    assert.equal(state().model.chosen, "fast");
    await controller.handle({ type: "setting", name: "model", value: "strong" });

    assert.equal(state().update, undefined);
    controller.connection.who!.extensions = { vscode: { version: "99.0.0", notes: { en: ["Ducks"] } }, url: "https://example.com/" };
    assert.deepEqual([state().update.version, state().update.notes], ["99.0.0", ["Ducks"]]);
    await controller.handle({ type: "dismissUpdate" });
    assert.equal(state().update, undefined);
  });

  await step("the welcome's buttons send their message", async () => {
    await controller.conversations.newConversation();
    await controller.handle({ type: "starter", action: "explain" });
    assert.match(entries()[0].text!, /^Explain what this code does/);
    assert.equal(entries().at(-1)!.kind, "answer");
    await controller.conversations.newConversation();
    await controller.handle({ type: "starter", action: "tests" });
    assert.equal(entries().at(-1)!.kind, "proposal");
    await controller.proposals.discardAll();
  });

  await step("the function with the cursor has its buttons, and they send only it", async () => {
    await controller.conversations.newConversation();
    const uri = vscode.Uri.file(path.join(folder, "src", "ducks.ts"));
    fs.writeFileSync(uri.fsPath, "export function quack(times: number) {\n  return times;\n}\n\nexport function swim() {\n  return 1;\n}\n\nconst pond = 3;\n");
    const shown = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    const found = async () => (await lenses(uri)).filter((l) => l.command?.command.startsWith("devfactory.function"));
    const configuration = () => vscode.workspace.getConfiguration("devfactory");
    const at = async (line: number, count: number) => {
      shown.selection = new vscode.Selection(line, 0, line, 0);
      for (let i = 0; i < 100 && (await found()).length !== count; i++) {
        await new Promise((r) => setTimeout(r, 200)); // the TypeScript extension is starting
      }
      return (await found()).map((l) => l.range.start.line);
    };
    assert.deepEqual(await at(5, 4), [4, 4, 4, 4]);
    assert.deepEqual(await at(8, 0), []);
    await configuration().update("functionButtons", "all", vscode.ConfigurationTarget.Global);
    assert.deepEqual(new Set(await at(8, 8)), new Set([0, 4]));
    const explain = (await found())[0].command!;
    await vscode.commands.executeCommand(explain.command, ...explain.arguments!);
    assert.match(entries()[0].text!, /^Explain what this code does/);
    assert.deepEqual([shown.selection.start.line, shown.selection.end.line], [0, 2]);
    const fix = (await found())[2].command!;
    await vscode.commands.executeCommand(fix.command, ...fix.arguments!);
    assert.equal(entries().filter((e) => e.role === "user").at(-1)!.text, "Look for bugs in quack and fix them.");
    assert.deepEqual(await at(5, 0), [], "while there are changes to decide, only their buttons");
    await controller.proposals.discardAll();
    await configuration().update("functionButtons", "off", vscode.ConfigurationTarget.Global);
    assert.deepEqual(await at(5, 0), []);
    await configuration().update("functionButtons", undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    fs.rmSync(uri.fsPath);
    await vscode.window.showTextDocument(document);
  });

  await step("a command that fails is explained or fixed with a click, once", async () => {
    await controller.conversations.newConversation();
    const terminal = controller.context.terminal;
    const fail = () => (terminal.last = { command: "npm test", exitCode: 1, output: "Error: no ducks", time: Date.now() });
    fail();
    assert.deepEqual([state().failure.command, state().failure.help], ["npm test", true]);
    await controller.handle({ type: "explainFailure" });
    assert.deepEqual([entries()[0].mode, entries()[0].text], ["ask", "Explain why npm test fails and how to fix it."]);
    assert.equal(state().failure, undefined);
    await new Promise((r) => setTimeout(r, 5));
    fail();
    await controller.handle({ type: "fixFailure" });
    assert.equal(entries().at(-1)!.kind, "proposal");
    await controller.proposals.discardAll();
    await new Promise((r) => setTimeout(r, 5));
    fail();
    await controller.handle({ type: "dismissFailure" });
    assert.equal(state().failure, undefined);
    terminal.forget();
  });

  await step("the managers see the summary of the week, and go back to the one before", async () => {
    await controller.handle({ type: "page", page: "summary" });
    const { week, weeksAgo } = state().page;
    assert.deepEqual([weeksAgo, week.near.length, week.before.people], [0, 1, 2]);
    await controller.handle({ type: "week", weeks: 1 });
    assert.ok(state().page.week.to < week.from);
    await controller.handle({ type: "page", page: "" });
  });
}

// Conflicts, encodings, the queue of tasks, and messages changed or asked again.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { act, agentRunner } from "./agentRunner";
import { step, waitFor, type Suite } from "./suite";

export async function messages(suite: Suite): Promise<void> {
  const { controller, state, folder, calc, config } = suite;
  const runAgentTask = agentRunner(suite);
  await step("Git helps: the conflicts of a file are resolved, and some lines say why they are so", async () => {
    await controller.conversations.newConversation();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd: folder, stdio: "pipe" });
    const target = path.join(folder, "src", "vat.ts");
    const commit = (text: string, message: string) => {
      fs.writeFileSync(target, text);
      git("add", "src/vat.ts");
      git("commit", "-q", "-m", message, "--", "src/vat.ts");
    };
    commit("// VAT\nexport const vat = 21;\n", "The VAT of 2012");
    const marked = "// VAT\n<<<<<<< HEAD\nexport const vat = 10;\n=======\nexport const vat = 4;\n>>>>>>> other\n";
    fs.writeFileSync(target, marked);
    const uri = vscode.Uri.file(target);
    await vscode.window.showTextDocument(uri);
    await waitFor(() => state().context.active?.conflicts === 1, "the button of the panel");
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri);
    assert.ok(lenses.some((l) => l.command?.command === "devfactory.resolveConflicts" && l.range.start.line === 1));
    await vscode.commands.executeCommand("devfactory.resolveConflicts", uri);
    const [asked, proposal, note] = state().history.slice(-3);
    assert.deepEqual([asked.mode, proposal.kind, note.kind], ["edit", "proposal", "note"]);
    assert.match(note.text, /git add/);
    await controller.handle({ type: "applyAll" });
    const document = await vscode.workspace.openTextDocument(uri);
    assert.equal(document.getText().replace(/\r/g, ""), "// VAT\nexport const vat = 10;\nexport const vat = 4;\n");
    await document.save();

    const editor = await vscode.window.showTextDocument(uri);
    editor.selection = new vscode.Selection(0, 3, 0, 3);
    await controller.conversations.newConversation();
    await vscode.commands.executeCommand("devfactory.why");
    const [question, answer] = state().history.slice(-2);
    assert.match(question.text, /src\/vat\.ts:1\)/);
    assert.equal(answer.kind, "answer");
    editor.selection = new vscode.Selection(1, 0, 1, 0);
    await vscode.commands.executeCommand("devfactory.why");
    assert.equal(state().history.length, 2, "nothing is asked of lines without history");
    assert.ok(state().error);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  await step("one choice sets how much the agent puts into a task", async () => {
    await controller.handle({ type: "agentLevel", value: "thorough" });
    assert.equal(state().agentLevel, "thorough");
    assert.equal(config().get("agentHelpers"), true);
    await controller.handle({ type: "setting", name: "agentReview", value: false });
    assert.equal(state().agentLevel, "custom");
    await controller.handle({ type: "agentLevel", value: "balanced" });
    assert.equal(state().agentLevel, "balanced");
    await config().update("agentReview", false, vscode.ConfigurationTarget.Global); // as before this step
    await controller.preferences.setAgentPlan(false);
  });

  await step("a file in the old encoding of Windows is changed and saved in it", async () => {
    await controller.conversations.newConversation();
    const old = path.join(folder, "src", "old.txt");
    fs.writeFileSync(old, Buffer.from("Informaci\xf3n\nprecio 1\n", "latin1"));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(old)); // as UTF-8: with a strange character
    const { requests } = await runAgentTask("Change the price", [
      { calls: [act("read_file", { path: "src/old.txt" })] },
      { calls: [act("edit_file", { path: "src/old.txt", old_text: "precio 1", new_text: "precio 2 €, año" })] },
      { answer: "Done." },
    ], [{ value: "always" }]);
    assert.match(requests[1].steps[0].results[0].text, /Información/);
    await controller.proposals.applyAll();
    const document = await vscode.workspace.openTextDocument(old);
    assert.equal(document.getText().replace(/\r\n/g, "\n"), "Información\nprecio 2 €, año\n");
    await document.save();
    assert.deepEqual(fs.readFileSync(old), Buffer.from("Informaci\xf3n\nprecio 2 \x80, a\xf1o\n", "latin1"));
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    fs.rmSync(old);
    await controller.conversations.newConversation();
  });

  await step("the tasks have their tab, wait in a queue and take over from a chat", async () => {
    await controller.handle({ type: "tab", tab: "chat" });
    await controller.conversations.newConversation();
    assert.deepEqual([state().tab, state().listing], ["chat", false]);
    await controller.tabs.setMode("ask");
    await controller.messenger.run("How does Calc work?");
    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const requests: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const go: Array<() => void> = [];
    client.agentStream = async (request: unknown) => {
      requests.push(structuredClone(request));
      await new Promise<void>((resolve) => go.push(resolve));
      return { answer: "Done.", tokens: 1 };
    };
    try {
      const first = controller.handle({ type: "toAgent", text: "" });
      await waitFor(() => go.length === 1, "the first task");
      assert.equal(state().tab, "agent");
      assert.match(JSON.stringify(requests[0]), /How does Calc work\?/);
      await controller.handle({ type: "tab", tab: "agent" });
      assert.equal(state().listing, true);
      const second = controller.messenger.run("The second one");
      await waitFor(() => state().agentTasks.some((task: { state: string }) => task.state === "waiting"), "the queue");
      await second;
      assert.equal(state().listing, true, "back to the list, to write another");
      await controller.messenger.run("The third one");
      const waiting = () => state().agentTasks.filter((task: { state: string }) => task.state === "waiting");
      assert.deepEqual(waiting().map((task: { title: string; place: number }) => [task.title, task.place]).sort(), [["The second one", 1], ["The third one", 2]]);
      await controller.handle({ type: "unqueue", id: waiting().find((task: { title: string }) => task.title === "The third one").id });
      go[0]();
      await first;
      await waitFor(() => go.length === 2, "the second task");
      assert.equal(requests[1].question.includes("The second one"), true);
      go[1]();
      await waitFor(() => state().agentTasks.find((task: { title: string }) => task.title === "The second one").state === "finished", "its end");
      assert.equal(go.length, 2);
    } finally {
      go.forEach((resolve) => resolve());
      delete client.agentStream;
      await controller.handle({ type: "tab", tab: "chat" });
    }
    assert.equal(state().tab, "chat");
    assert.equal(state().mode, "ask");
  });

  await step("a sent message is changed and sent again, and brings what it names with @", async () => {
    await controller.conversations.newConversation();
    await controller.tabs.setMode("ask");
    await controller.messenger.run("First");
    await controller.messenger.run("Second");
    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const stream = client.askStream;
    const requests: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    client.askStream = async (request: unknown, ...rest: unknown[]) => (requests.push(structuredClone(request)), stream.call(client, request, ...rest));
    try {
      await controller.handle({ type: "resend", id: state().history[0].id, text: "Look at @changes and @errors" });
    } finally {
      delete client.askStream;
    }
    assert.deepEqual(state().history.map((e: { role: string }) => e.role), ["user", "assistant"]);
    assert.match(requests[0].question, /not committed yet/);
    assert.match(requests[0].question, /Problems|no errors/);
    const found = await controller.context.suggest("cha", 8);
    assert.equal(found[0].kind, "special");
    assert.ok((await controller.context.suggest("src", 8)).some((m) => m.kind === "folder" && m.label === "src/"));
  });

  await step("an answer that was no good is asked again, saying why, and the new one takes its place", async () => {
    await controller.conversations.newConversation();
    await controller.tabs.setMode("ask");
    await controller.messenger.run("First");
    await controller.messenger.run("Second");
    const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const stream = client.askStream;
    const requests: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    client.askStream = async (request: unknown, ...rest: unknown[]) => (requests.push(structuredClone(request)), stream.call(client, request, ...rest));
    try {
      const [, first, , second] = state().history;
      await controller.handle({ type: "rate", id: first.id, good: false });
      await controller.handle({ type: "rate", id: second.id, good: false });
      assert.deepEqual([1, 3].map((i) => Boolean(state().history[i].again)), [false, true], "only the latest one");
      await controller.handle({ type: "again", id: first.id, reason: "wrong", text: "" });
      assert.equal(requests.length, 0);
      await controller.handle({ type: "again", id: second.id, reason: "wrong", text: "it is blue" });
    } finally {
      delete client.askStream;
    }
    assert.equal(state().history.length, 4);
    assert.match(requests[0].question, /^Second[^]*It had mistakes[^]*it is blue/);
    assert.match(requests[0].question, /Developer: First/);
    assert.doesNotMatch(requests[0].question, /\n\nYou: /);
    assert.equal(state().history[3].rating, undefined);
  });

  await step("a quick button does its thing and leaves the mode ready to refine", async () => {
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(calc));
    await controller.conversations.newConversation();
    await controller.handle({ type: "quick", mode: "document", text: "" });
    assert.deepEqual([state().history[0].mode, state().mode], ["document", "edit"]);
    await controller.handle({ type: "discardAll" });
  });
}

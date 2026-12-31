// Messages sent again, answers used, and several chats at once.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Thread } from "../core/history";
import { lf, step, waitFor, type Suite } from "./suite";

export async function conversations(suite: Suite): Promise<void> {
  const { controller, state, folder, entries } = suite;
  await step("a cancelled message can be sent again, in place of it", async () => {
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "One.cs")));
    await waitFor(() => state().context.active?.path === "src/One.cs", "One.cs");
    await controller.conversations.newConversation();
    await controller.tabs.setMode("edit");
    const running = controller.messenger.run("send me twice");
    await new Promise((r) => setTimeout(r, 200)); // the demo takes 600 ms
    controller.tasks.cancel();
    await running;
    assert.equal(entries().at(-1)!.retry, true);
    await controller.tabs.setMode("ask");
    await controller.handle({ type: "retry" });
    assert.deepEqual(entries().map((e) => e.kind ?? `${e.mode}: ${e.text}`), ["edit: send me twice", "proposal"]);
    await controller.handle({ type: "retry" });
    assert.equal(entries().length, 2, "nothing to send again");
    await controller.proposals.discardAll();
  });

  await step("a follow-up question carries what was said before, and a new chat starts clean", async () => {
    await controller.conversations.newConversation();
    await controller.tabs.setMode("ask");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = (controller as any).connection.client;
    const real = client.askStream;
    const questions: string[] = [];
    client.askStream = function (request: { question: string; steps?: unknown[] }, ...rest: unknown[]) {
      if (!request.steps?.length) { // the same question goes again after the model looks at the project
        questions.push(request.question);
      }
      return real.call(this, request, ...rest);
    };
    try {
      await controller.messenger.run("What is One for?");
      await controller.messenger.run("And why?");
      await controller.conversations.newConversation();
      await controller.messenger.run("Something else");
    } finally {
      client.askStream = real;
    }
    assert.ok(!questions[0].includes("Earlier in this conversation"));
    assert.match(questions[1], /^And why\?\n[^]*Earlier in this conversation[^]*Developer: What is One for\?\n\nYou: /);
    assert.ok(!questions[1].includes("Developer: And why?"));
    assert.ok(!questions[2].includes("Earlier in this conversation"));
  });

  await step("an answer can be turned into a change, in the file it was about", async () => {
    await controller.conversations.newConversation();
    await controller.tabs.setMode("ask");
    await controller.messenger.run("How do I improve this?");
    const answer = entries().at(-1)!;
    assert.equal(answer.doable, true);
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "Two.cs")));
    await waitFor(() => state().context.active?.path === "src/Two.cs", "Two.cs");
    await controller.handle({ type: "doIt", id: answer.id });
    assert.equal(entries().at(-1)!.kind, "proposal", JSON.stringify(entries().at(-1)));
    assert.deepEqual(entries().at(-2)!.files, ["src/One.cs", "your answer"]);
    assert.equal(state().proposal.changes[0].path, "src/One.cs");
    await controller.proposals.discardAll();
  });

  await step("files named in an answer, and the attached ones, open at their line", async () => {
    await controller.conversations.newConversation();
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "One.cs")));
    await waitFor(() => state().context.active?.path === "src/One.cs", "One.cs");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = (controller as any).connection.client;
    const real = client.askStream;
    client.askStream = async () => ({ answer: "See `src/Two.cs:2`, One.cs and src/Missing.cs:4.", tokens: 0 });
    try {
      await controller.tabs.setMode("ask");
      await controller.messenger.run("Where?");
    } finally {
      client.askStream = real;
    }
    const [question, answer] = state().history;
    assert.deepEqual(question.links, ["src/One.cs"]);
    assert.deepEqual(answer.links.sort(), ["One.cs", "src/Two.cs:2"]);
    await controller.handle({ type: "openLink", id: answer.id, text: "src/Two.cs:2" });
    assert.equal(path.basename(vscode.window.activeTextEditor!.document.uri.fsPath), "Two.cs");
    assert.equal(vscode.window.activeTextEditor!.selection.active.line, 1);
    await controller.handle({ type: "openLink", id: answer.id, text: "../../outside.txt" });
    assert.match(state().error, /no longer there/);
  });

  await step("an answer goes to the chat it was asked in, even if another one is opened meanwhile", async () => {
    await controller.conversations.newConversation();
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "One.cs")));
    const kinds = (chat: Thread) => chat.entries.map((e) => (e.role === "user" ? "user" : e.kind));
    for (const [mode, reply] of [["ask", "answer"], ["edit", "proposal"]] as const) {
      await controller.tabs.setMode(mode);
      const running = controller.messenger.run("Asked in the first chat");
      const first = controller.history.current;
      await controller.conversations.newConversation();
      const second = controller.history.current;
      await running;
      assert.notEqual(first.id, second.id);
      assert.deepEqual(kinds(first), ["user", reply]);
      assert.deepEqual(kinds(second), []);
      if (mode === "edit") {
        const one = await vscode.workspace.openTextDocument(path.join(folder, "src", "One.cs"));
        assert.ok(!lf(one).includes("Patogramer demo"), "the files show the changes of the open chat only");
        assert.equal(state().proposal, undefined);
        await controller.handle({ type: "openConversation", id: first.id });
        assert.ok(lf(one).includes("Patogramer demo"));
        assert.equal(state().proposal.changes[0].blocks, 1);
        await controller.conversations.newConversation();
        assert.ok(!lf(one).includes("Patogramer demo"));
        await controller.handle({ type: "openConversation", id: first.id });
        await controller.proposals.discardAll();
        assert.ok(!lf(one).includes("Patogramer demo"));
      }
    }
  });

  await step("one chat works while another one answers", async () => {
    await controller.conversations.newConversation();
    await controller.tabs.setMode("edit");
    const first = controller.history.current;
    const working = controller.messenger.run("Slow change");
    await controller.conversations.newConversation();
    assert.equal(state().busy, "");
    assert.deepEqual(state().elsewhere.map((o: { id: string; title: string }) => [o.id, o.title]), [[first.id, "Slow change"]]);
    await controller.tabs.setMode("ask");
    await Promise.all([working, controller.messenger.run("Meanwhile")]);
    assert.deepEqual(entries().map((e) => e.kind ?? e.text), ["Meanwhile", "answer"]);
    assert.deepEqual(state().elsewhere, []);
    await controller.handle({ type: "openConversation", id: first.id });
    assert.equal(state().proposal.changes[0].status, "pending");
    await controller.proposals.discardAll();
  });

  await step("undoing a round keeps what was changed later in other lines", async () => {
    const file = path.join(folder, "src", "Later.cs");
    fs.writeFileSync(file, "class Later\n{\n    int a;\n    int b;\n    int c;\n    int d;\n}\n");
    const doc = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(doc);
    await waitFor(() => state().context.active?.path === "src/Later.cs", "Later.cs");
    await controller.conversations.newConversation();
    await controller.tabs.setMode("edit");
    await controller.messenger.run("to be undone");
    const { id } = entries().at(-1)!;
    await controller.proposals.applyAll();
    const edit = new vscode.WorkspaceEdit();
    const line = lf(doc).split("\n").indexOf("    int d;");
    edit.insert(doc.uri, new vscode.Position(line, 0), "    int later;\n");
    await vscode.workspace.applyEdit(edit);
    await controller.proposals.undoRound(id, false);
    assert.equal(lf(doc), "class Later\n{\n    int a;\n    int b;\n    int c;\n    int later;\n    int d;\n}\n");
    await doc.save();
  });
}

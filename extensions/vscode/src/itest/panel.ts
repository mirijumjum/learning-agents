// What the panel does with a message: answers, the check, conversations, the context.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { lenses, lf, step, waitFor, type Suite } from "./suite";

export async function panel(suite: Suite): Promise<void> {
  const { controller, inlineChat, state, folder, calc, original, document } = suite;
  await step("answers appear while they are written", async () => {
    await controller.tabs.setMode("ask");
    let seen = false;
    const running = controller.messenger.run("What does Add do?");
    await waitFor(() => {
      const last = state().history.at(-1);
      seen = seen || Boolean(last?.streaming && last.text);
      return seen || (!last?.streaming && last?.kind === "answer");
    }, "a streamed piece");
    await running;
    const last = state().history.at(-1);
    assert.ok(seen, "a partial answer was shown");
    assert.equal(last.kind, "answer");
    assert.equal(last.streaming, false);
    assert.ok(last.text.length > 40);
  });

  await step("the project check runs, and Fix it sends its output", async () => {
    await vscode.workspace.getConfiguration("patogramer").update("checkCommand", "node -e \"console.log('3 tests, 1 failed'); process.exit(2)\"", vscode.ConfigurationTarget.Global);
    await controller.runCheck();
    const check = state().history.at(-1);
    assert.equal(check.kind, "check");
    assert.equal(check.exitCode, 2);
    assert.match(check.output, /1 failed/);
    await controller.shortcuts.fixCheck(check.id);
    const message = state().history.filter((e: { role: string }) => e.role === "user").at(-1);
    assert.match(message.text, /^Fix what makes node/);
    assert.ok(message.files.some((f: string) => f.startsWith("output of node")), message.files.join(", "));
    assert.equal(state().history.at(-1).kind, "proposal");
  });

  await step("conversations: a new one starts empty, search finds the old one, export writes Markdown", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const history = (controller as any).history;
    const first = history.current.id;
    await controller.conversations.newConversation();
    assert.equal(state().history.length, 0);
    assert.equal(state().thread.count, 2);
    assert.equal(lf(document).split("Patogramer demo").length - 1, 1, "the blocks of the old conversation were withdrawn");
    const [match] = history.search("make add ADD");
    assert.equal(match.thread.id, first);
    history.switchTo(first);
    await controller.conversations.export();
    const exported = vscode.window.activeTextEditor!.document;
    assert.equal(exported.languageId, "markdown");
    assert.match(exported.getText(), /^# Make Add add\n[\s\S]*## Patogramer/);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  });

  await step("the commit message is written from the staged changes", async () => {
    await vscode.window.showTextDocument(document);
    await document.save();
    execFileSync("git", ["init", "-q"], { cwd: folder });
    execFileSync("git", ["add", "src/Calc.cs"], { cwd: folder });
    await controller.git.commitMessage();
    const answer = state().history.at(-1);
    assert.equal(answer.kind, "answer", JSON.stringify(answer));
    assert.match(answer.text, /^For the staged changes:\n\n```\nUpdate Calc.cs\n\n- src\/Calc.cs: \+\d+ -0\n```$/);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const repo = vscode.extensions.getExtension<any>("vscode.git")?.exports?.getAPI?.(1)?.repositories?.[0];
    const written = repo ? repo.inputBox.value : await vscode.env.clipboard.readText();
    assert.match(written, /^Update Calc.cs/);
  });

  await step("the panel shows how much context will be sent", async () => {
    await vscode.window.showTextDocument(document);
    await waitFor(() => state().context.size?.files >= 1, "the context size");
    const size = state().context.size;
    assert.ok(size.chars >= document.getText().length, JSON.stringify(size));
    assert.ok(size.limit > 100_000);
  });

  await step("@ suggests files and symbols, and choosing one adds it", async () => {
    const posted: { type: string; seq?: unknown; items?: { label: string; full: string; kind: string }[] }[] = [];
    const listener = controller.onDidPost((m) => posted.push(m as never));
    try {
      await controller.handle({ type: "mention", query: "Shap", seq: 7 });
      const reply = posted.find((m) => m.type === "mentions");
      assert.ok(reply, "a mentions reply");
      assert.equal(reply.seq, 7);
      const shapesItem = reply.items!.find((i) => i.kind === "file" && i.label === "Shapes.cs");
      assert.ok(shapesItem, JSON.stringify(reply.items));
      await controller.handle({ type: "addMention", full: shapesItem.full });
      await waitFor(() => state().context.files.some((f: { path: string }) => f.path === "src/Shapes.cs"), "Shapes.cs in the context");
      await controller.handle({ type: "dropFiles", uris: [vscode.Uri.file(path.join(folder, "src", "New.cs")).toString(), "not-a-file"] });
      assert.ok(!state().context.files.some((f: { path: string }) => f.path === "src/New.cs"), "a missing file is not added");
      await controller.handle({ type: "dropFiles", uris: [calc.toString()] });
      assert.ok(state().context.files.some((f: { path: string }) => f.path === "src/Calc.cs"));
      for (const f of state().context.files) {
        await controller.handle({ type: "removeFile", path: f.path });
      }
    } finally {
      listener.dispose();
    }
  });

  await step("Ctrl+I opens a chat in the editor: it answers there and proposes changes in the file", async () => {
    fs.writeFileSync(calc.fsPath, original);
    const doc = await vscode.workspace.openTextDocument(calc);
    const shown = await vscode.window.showTextDocument(doc);
    await waitFor(() => lf(doc) === original, "Calc.cs as it was");
    shown.selection = new vscode.Selection(4, 0, 4, 10);
    await vscode.commands.executeCommand("patogramer.inlineChat");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const threads: Set<vscode.CommentThread> = (inlineChat as any).threads;
    assert.equal(threads.size, 1);
    const thread = [...threads][0];
    assert.equal(thread.range?.start.line, 4);
    await vscode.commands.executeCommand("patogramer.inlineChat.ask", { thread, text: "What does this do?" });
    assert.equal(thread.comments.length, 2);
    assert.equal(thread.comments[0].body, "What does this do?");
    const answer = thread.comments[1].body;
    assert.ok(typeof answer !== "string" && answer.value.length > 20, String(answer));
    await vscode.commands.executeCommand("patogramer.inlineChat.change", { thread, text: "Make Add add" });
    assert.equal(thread.comments.length, 4);
    assert.match((thread.comments[3].body as vscode.MarkdownString).value, /Alt\+Y/);
    assert.ok((await lenses(calc)).some((l) => l.command?.command === "patogramer.acceptBlock"), "Keep/Discard in the file");
    await vscode.commands.executeCommand("patogramer.rejectFile", calc.toString());
    await waitFor(() => lf(doc) === original, "the proposal discarded");
    await vscode.commands.executeCommand("patogramer.inlineChat.close", thread);
    assert.equal(threads.size, 0);
  });
}

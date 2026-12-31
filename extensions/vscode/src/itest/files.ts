// Which file a message is about, and the changes of each chat.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { lenses, lf, step, waitFor, type Suite } from "./suite";

export async function files(suite: Suite): Promise<void> {
  const { controller, state, folder, document } = suite;
  await step("changing file: the next message is about the open file, and proposes there", async () => {
    await controller.conversations.newConversation();
    await controller.tabs.setMode("edit");
    const one = vscode.Uri.file(path.join(folder, "src", "One.cs"));
    const two = vscode.Uri.file(path.join(folder, "src", "Two.cs"));
    fs.writeFileSync(one.fsPath, "class One\n{\n}\n");
    fs.writeFileSync(two.fsPath, "class Two\n{\n}\n");
    const has = async (uri: vscode.Uri) => lf(await vscode.workspace.openTextDocument(uri)).includes("Patogramer demo");

    const first = await vscode.window.showTextDocument(one);
    first.selection = new vscode.Selection(1, 0, 1, 1);
    await waitFor(() => state().context.active?.path === "src/One.cs", "One.cs");
    await controller.messenger.run("change one");
    assert.ok(await has(one));

    await vscode.window.showTextDocument(two);
    await waitFor(() => state().context.active?.path === "src/Two.cs", "Two.cs");
    await controller.messenger.run("change two");
    assert.ok(await has(two), "the change is in the open file");
    assert.ok(await has(one), "the undecided change of the other file is still there");
    assert.match(state().history.at(-1).summary, /Two\.cs/);
    assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), two.toString(), "the open file stays in front");
    assert.equal(state().history.at(-2).files[0], "src/Two.cs");

    const cancelled = controller.messenger.run("never mind");
    await new Promise((r) => setTimeout(r, 250)); // the demo takes 600 ms
    controller.tasks.cancel();
    await cancelled;
    assert.equal(state().history.at(-1).kind, "note");
    assert.ok((await has(one)) && (await has(two)), "cancelling puts the undecided changes back");
    assert.ok(controller.proposals.blocksLeft() >= 2);

    await controller.proposals.discardAll();
    assert.ok(!(await has(one)) && !(await has(two)));
  });

  await step("a file of another repository can be changed right after", async () => {
    const elsewhere = path.join(path.dirname(folder), "other");
    fs.mkdirSync(elsewhere, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: elsewhere });
    const three = vscode.Uri.file(path.join(elsewhere, "Three.cs"));
    fs.writeFileSync(three.fsPath, "class Three\n{\n}\n");
    const doc = await vscode.workspace.openTextDocument(three);
    await vscode.window.showTextDocument(doc);
    await waitFor(() => state().context.active?.path === "Three.cs", "Three.cs");
    await controller.messenger.run("change three");
    assert.ok(lf(doc).includes("Patogramer demo"), JSON.stringify(state().history.at(-1)));
    const entry = state().history.at(-1).id;
    await controller.proposals.applyAll();
    assert.ok(lf(doc).includes("Patogramer demo"));
    await vscode.window.showTextDocument(document); // undoing works from any file
    await controller.proposals.undoRound(entry, false);
    assert.equal(lf(doc), "class Three\n{\n}\n");
  });

  await step("a chat can be deleted from the panel, with its undecided changes", async () => {
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "Two.cs")));
    await controller.conversations.newConversation();
    await controller.messenger.run("to be deleted");
    const count = state().thread.count;
    await controller.handle({ type: "deleteConversation" });
    assert.equal(state().thread.count, count - 1);
    assert.notEqual(state().thread.title, "to be deleted");
    assert.ok(!lf(vscode.window.activeTextEditor!.document).includes("Patogramer demo"));
  });

  await step("a CI file shows its changes like any other, and Auto leaves it for the developer", async () => {
    const ci = vscode.Uri.file(path.join(folder, ".github", "workflows", "tests.yml"));
    const yml = "name: tests\non: push\n";
    fs.mkdirSync(path.dirname(ci.fsPath), { recursive: true });
    fs.writeFileSync(ci.fsPath, yml);
    const doc = await vscode.workspace.openTextDocument(ci);
    const files = vscode.workspace.getConfiguration("files");
    for (const mode of ["review", "auto"]) {
      await controller.conversations.newConversation();
      await controller.preferences.setProposalMode(mode);
      await vscode.window.showTextDocument(doc);
      await waitFor(() => state().context.active?.path === ".github/workflows/tests.yml", "tests.yml");
      await controller.messenger.run(`change CI in ${mode}`);
      const [change] = state().proposal.changes;
      assert.deepEqual([change.sensitive, change.status, change.blocks], [true, "pending", 1], JSON.stringify(change));
      assert.ok(lf(doc).includes("Patogramer demo"), "the change is in the editor");
      assert.equal(fs.readFileSync(ci.fsPath, "utf8"), yml, "and not on disk");
      assert.ok((await lenses(ci)).some((l) => l.command?.title.includes("Sensitive file")), "with a warning");
      await controller.proposals.discardAll();
      assert.equal(lf(doc), yml);
    }
    await controller.preferences.setProposalMode("review");
    try {
      // With auto save it would reach the disk before the decision: the diff opens instead, and the panel says why.
      await files.update("autoSave", "afterDelay", vscode.ConfigurationTarget.Global);
      await controller.conversations.newConversation();
      await vscode.window.showTextDocument(doc);
      await controller.messenger.run("change CI with auto save");
      const [change] = state().proposal.changes;
      assert.equal(change.blocks, null);
      assert.match(change.note, /auto save is on/);
      assert.equal(lf(doc), yml);
      await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, "the diff");
      await controller.proposals.discardAll();
    } finally {
      await files.update("autoSave", undefined, vscode.ConfigurationTarget.Global);
    }
  });
}

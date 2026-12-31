// A proposal: shown in the file, kept, discarded and undone.
import assert from "node:assert/strict";
import * as vscode from "vscode";
import { lenses, lf, step, waitFor, type Suite } from "./suite";

export async function proposals(suite: Suite): Promise<void> {
  const { controller, state, calc, original, document } = suite;
  await step("demo mode connects", async () => {
    await vscode.workspace.getConfiguration("devfactory").update("demoMode", true, vscode.ConfigurationTarget.Global);
    await waitFor(() => state().connection.demo && state().connection.connected, "the demo connection");
  });

  await step("the first steps show until they are done", async () => {
    assert.deepEqual(state().firstSteps, { connected: true, asked: false, kept: false });
  });

  await step("a proposal is shown in the file, as a green block with Keep and Discard", async () => {
    await controller.tabs.setMode("edit");
    await controller.messenger.run("Make Add add");
    const lines = lf(document).split("\n");
    assert.match(lines[4], /^ {4}\/\/ Patogramer demo: .*\(Make Add add\)$/);
    assert.equal(lines.length, original.split("\n").length + 1);
    const change = state().proposal.changes[0];
    assert.equal(change.blocks, 1);
    const found = await lenses(calc);
    assert.deepEqual(found.map((l) => l.command?.command).filter(Boolean).sort(), ["devfactory.acceptBlock", "devfactory.acceptFile", "devfactory.rejectBlock", "devfactory.rejectFile"]);
    assert.equal(found.find((l) => l.command?.command === "devfactory.acceptBlock")?.range.start.line, 4);
    assert.ok(document.isDirty, "the file is changed in the editor, not saved");
    // The editor title has Keep all / Discard all while the file has changes to decide.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inline = (controller as any).proposals.inline;
    const ranges = inline.styles.add;
    assert.ok(ranges, "the added-lines style exists");
    const hover = inline.hover(document, inline.previews.get(calc.toString()).model.hunks[0]);
    assert.match(hover.value, /\[\$\(check\) Keep\]\(command:devfactory\.acceptBlock\?/);
    assert.match(hover.value, /\[\$\(discard\) Discard\]\(command:devfactory\.rejectBlock\?/);
  });

  await step("rejecting the block puts the file back", async () => {
    const reject = (await lenses(calc)).find((l) => l.command?.command === "devfactory.rejectBlock")!;
    await vscode.commands.executeCommand(reject.command!.command, ...reject.command!.arguments!);
    assert.equal(lf(document), original);
    assert.equal(state().proposal.changes[0].status, "discarded");
    assert.equal((await lenses(calc)).length, 0);
  });

  await step("a new message proposes again; accepting keeps the line", async () => {
    await controller.messenger.run("Try again");
    assert.equal(state().proposal.changes[0].blocks, 1);
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("devfactory.acceptFile"); // the ✓ button in the editor title
    assert.match(lf(document), /\(Try again\)/);
    assert.equal(lf(document).split("Patogramer demo").length - 1, 1);
    assert.equal(state().proposal.changes[0].status, "applied");
    assert.equal(state().firstSteps, undefined, "asked and kept: done");
  });

  await step("with Accept everything, the change is written at once, with no blocks", async () => {
    await controller.preferences.setProposalMode("auto");
    assert.equal(state().proposalMode, "auto");
    await controller.messenger.run("Accept it all");
    assert.match(lf(document), /\(Accept it all\)/);
    assert.equal(lf(document).split("Patogramer demo").length - 1, 1, "the demo comment is replaced, not added twice");
    assert.equal(state().proposal.changes[0].status, "applied");
    assert.equal(state().proposal.changes[0].blocks, null);
    assert.equal((await lenses(calc)).length, 0);
    await controller.preferences.setProposalMode("review");
  });

  await step("the chat keeps every message", async () => {
    const history = state().history;
    assert.deepEqual(history.map((e: { role: string; kind?: string }) => e.kind ?? e.role), ["user", "proposal", "user", "proposal", "user", "proposal"]);
    assert.deepEqual(history[0].files, ["src/Calc.cs"]);
    assert.equal(history[5].live, true);
    assert.equal(history[1].live, false);
  });
}

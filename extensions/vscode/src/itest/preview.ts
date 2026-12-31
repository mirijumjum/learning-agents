// The blocks of a change inside the file, and the ways to decide them.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { PendingChange } from "../core/proposal";
import { lenses, lf, step, waitFor, type Suite } from "./suite";

export async function preview(suite: Suite): Promise<void> {
  const { controller, state, folder, calc, document, inline } = suite;
  const shapes = vscode.Uri.file(path.join(folder, "src", "Shapes.cs"));
  const before = ["class Shapes", "{", "    int Sides = 3;", "    int Old() => 0;", "    // keep", "    int Gone() => 1;", "}", ""].join("\n");
  const after = ["// header", "class Shapes", "{", "    int Sides = 4;", "    // keep", "}", ""].join("\n");
  fs.writeFileSync(shapes.fsPath, before);

  await step("added, modified and removed lines are separate blocks; typing moves them", async () => {
    const pending = new PendingChange({ path: "src/Shapes.cs", action: "modify", content: after, diff: "" }, before);
    assert.equal(await inline.show(folder, pending, { ask: false, focus: true, reveal: true }), true);
    const doc = await vscode.workspace.openTextDocument(shapes);
    assert.deepEqual(lf(doc).split("\n"), ["// header", "class Shapes", "{", "    int Sides = 4;", "    // keep", "    int Gone() => 1;", "}", ""]);
    const starts = () => lenses(shapes).then((all) => all.filter((l) => l.command?.command === "devfactory.acceptBlock").map((l) => l.range.start.line));
    assert.deepEqual(await starts(), [0, 3, 5]);
    const shown = await vscode.window.showTextDocument(doc);
    await shown.edit((e) => e.insert(new vscode.Position(1, 0), "// mine\n"));
    assert.deepEqual(await starts(), [0, 4, 6]);
    assert.equal(inline.blocksLeft(pending), 3);

    const ids: string[] = (await lenses(shapes)).filter((l) => l.command?.command === "devfactory.acceptBlock").map((l) => l.command!.arguments![1]);
    const key = shapes.toString();
    await vscode.commands.executeCommand("devfactory.rejectBlock", key, ids[0]); // drop the header
    await vscode.commands.executeCommand("devfactory.acceptBlock", key, ids[2]); // remove Gone()
    await vscode.commands.executeCommand("devfactory.acceptBlock", key, ids[1]); // keep 4 sides (Old() goes too)
    assert.equal(lf(doc), ["// mine", "class Shapes", "{", "    int Sides = 4;", "    // keep", "}", ""].join("\n"));
    assert.equal(inline.blocksLeft(pending), undefined);
  });

  await step("in a modified line, only the words that change are marked, and each line says what it was", async () => {
    const uri = path.join(folder, "src", "Words.cs");
    const [old, now] = ["a\n    int x = 1;\n    int y = 2;\nz\n", "a\n    int x = 10;\n    long y = 2;\nz\n"];
    fs.writeFileSync(uri, old);
    const pending = new PendingChange({ path: "src/Words.cs", action: "modify", content: now, diff: "" }, old);
    await inline.show(folder, pending, { ask: false, focus: true, reveal: true });
    const shown = vscode.window.activeTextEditor!.document;
    const hunk = inline.previews.get(shown.uri.toString()).model.hunks[0];
    const { words, was } = inline.insideOf(hunk) as { words: vscode.Range[]; was: vscode.DecorationOptions[] };
    assert.deepEqual(words.map((r) => shown.getText(r)), ["10", "long"]);
    assert.deepEqual(was.map((w) => [w.range.start.line, w.renderOptions?.after?.contentText?.trim()]), [[1, "was: int x = 1;"], [2, "was: int y = 2;"]]);
    await vscode.commands.executeCommand("devfactory.rejectFile");
  });

  await step("a proposed new file is created, and rejecting it removes it", async () => {
    const created = vscode.Uri.file(path.join(folder, "src", "New.cs"));
    const pending = new PendingChange({ path: "src/New.cs", action: "create", content: "class New\n{\n}\n", diff: "" }, undefined);
    assert.equal(await inline.show(folder, pending, { ask: false, focus: false, reveal: true }), true);
    assert.ok(fs.existsSync(created.fsPath));
    assert.equal(lf(await vscode.workspace.openTextDocument(created)), "class New\n{\n}\n");
    await vscode.commands.executeCommand("devfactory.rejectFile", created.toString());
    await waitFor(() => !fs.existsSync(created.fsPath), "the new file to be removed", 3000);
  });

  await step("the open tabs can be added to the context at once", async () => {
    await controller.context.addOpenFiles();
    const files = state().context.files.map((f: { path: string }) => f.path).sort();
    assert.ok(files.includes("src/Calc.cs") && files.includes("src/Shapes.cs"), files.join(", "));
  });

  await step("the lightbulb on an error offers Patogramer: fix, which proposes a change", async () => {
    await vscode.window.showTextDocument(document);
    const diagnostics = vscode.languages.createDiagnosticCollection("itest");
    const range = new vscode.Range(5, 4, 5, 20);
    diagnostics.set(calc, [new vscode.Diagnostic(range, "Add subtracts instead of adding", vscode.DiagnosticSeverity.Error)]);
    const actions = (await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", calc, range)) ?? [];
    const fix = actions.find((a) => a.title.startsWith("Patogramer: fix"));
    assert.ok(fix, actions.map((a) => a.title).join(" | "));
    assert.ok(actions.some((a) => a.title.startsWith("Patogramer: explain")));
    const before = lf(document);
    await vscode.commands.executeCommand(fix.command!.command, ...fix.command!.arguments!);
    diagnostics.dispose();
    const message = state().history.filter((e: { role: string }) => e.role === "user").at(-1);
    assert.equal(message.mode, "fix");
    assert.match(message.text, /^Fix this error, line 6: Add subtracts instead of adding/);
    assert.ok(state().proposal.changes[0].blocks >= 1);
    (controller as unknown as { itestBefore: string }).itestBefore = before;
  });

  await step("Alt+] moves to the block and Alt+Y accepts it", async () => {
    const editor = vscode.window.activeTextEditor!;
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand("devfactory.nextBlock");
    const starts = (await lenses(calc)).filter((l) => l.command?.command === "devfactory.acceptBlock").map((l) => l.range.start.line);
    assert.ok(starts.includes(editor.selection.active.line), `cursor ${editor.selection.active.line}, blocks ${starts}`);
    for (let i = 0; i < 5 && state().proposal.changes[0].status === "pending"; i++) {
      await vscode.commands.executeCommand("devfactory.acceptBlockAtCursor");
    }
    assert.equal(state().proposal.changes[0].status, "applied");
    assert.match(lf(document), /\(Fix this error, line 6/);
  });

  await step("a whole round can be undone from the history", async () => {
    const proposal = state().history.filter((e: { kind?: string }) => e.kind === "proposal").at(-1);
    assert.equal(proposal.undo, true);
    await controller.proposals.undoRound(proposal.id, false);
    assert.equal(lf(document), (controller as unknown as { itestBefore: string }).itestBefore);
    assert.match(state().history.at(-1).text, /^Round undone: 1 file/);
  });
}

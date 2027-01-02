// Code suggested while typing, and the next edit.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { step, waitFor, type Suite } from "./suite";

export async function suggestions(suite: Suite): Promise<void> {
  const { controller, nextEdits, state, folder, calc, config } = suite;
  await step("code is suggested while typing, only when it is on", async () => {
    const { Completions } = await import("../completions");
    const provider = new Completions(controller.typing);
    const document = await vscode.workspace.openTextDocument(calc);
    const line = document.lineAt(2);
    const ask = () => provider.provideInlineCompletionItems(document, line.range.end, { triggerKind: vscode.InlineCompletionTriggerKind.Invoke, selectedCompletionInfo: undefined }, new vscode.CancellationTokenSource().token);
    try {
      assert.equal((await ask()).length, 0);
      await controller.handle({ type: "setting", name: "completions", value: true });
      assert.match(String((await ask())[0].insertText), /Patogramer demo/);
    } finally {
      await config().update("completions", undefined, vscode.ConfigurationTarget.Global);
      provider.dispose();
    }
  });

  await step("the next edit is shown where it goes, and Tab goes there and accepts it", async () => {
    const file = path.join(folder, "src", "next.ts");
    fs.writeFileSync(file, "f(price);\nconst other = 1;\ng(price);\n");
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    const rename = (from: string, to: string) => editor.edit((edit) => edit.replace(new vscode.Range(0, 2, 0, 2 + from.length), to));
    const type = () => rename("price", "cost");
    try {
      await type();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      assert.equal(nextEdits.current, undefined, "nothing while it is off");
      await rename("cost", "price"); // the command "undo" does nothing if the window has no focus
      await controller.handle({ type: "setting", name: "completions", value: true });
      editor.selection = new vscode.Selection(0, 2, 0, 2);
      await type();
      await waitFor(() => nextEdits.current !== undefined, "the next edit");
      assert.deepEqual([nextEdits.current!.line, nextEdits.current!.new], [2, ["g(cost);"]]);
      await vscode.commands.executeCommand("patogramer.nextEdit");
      assert.equal(editor.selection.active.line, 2);
      await vscode.commands.executeCommand("patogramer.nextEdit");
      assert.equal(editor.document.getText().replace(/\r/g, ""), "f(cost);\nconst other = 1;\ng(cost);\n");
      assert.equal(state().typing.week.nextAccepted, 1);

      await controller.handle({ type: "pauseSuggestions", value: true });
      assert.ok(state().typing.pausedUntil);
      assert.equal(controller.typing.clientFor(editor.document), undefined);
      await controller.handle({ type: "pauseSuggestions", value: false });
      assert.ok(controller.typing.clientFor(editor.document));
      await controller.handle({ type: "suggestIn", language: "typescript", value: false });
      assert.deepEqual(state().typing.off, ["typescript"]);
      assert.equal(controller.typing.clientFor(editor.document), undefined);
      await controller.handle({ type: "suggestIn", language: "typescript", value: true });
      await vscode.commands.executeCommand("patogramer.suggestions");
      assert.equal(state().page.id, "suggestions");
      await controller.handle({ type: "page", page: "" });
    } finally {
      await config().update("completions", undefined, vscode.ConfigurationTarget.Global);
      await config().update("completionsOffFor", undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
      fs.rmSync(file);
    }
  });
}

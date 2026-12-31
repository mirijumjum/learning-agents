// Going on to the next change, saving with undecided ones, and reading the whole repository.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { PendingChange } from "../core/proposal";
import { lenses, step, waitFor, type Suite } from "./suite";

export async function deciding(suite: Suite): Promise<void> {
  const { controller, state, folder, inline } = suite;
  await step("deciding the last change of a file goes on to the next one", async () => {
    const [a, b] = ["GuideA.cs", "GuideB.cs"].map((name) => {
      fs.writeFileSync(path.join(folder, "src", name), "class X\n{\n}\n");
      return new PendingChange({ path: `src/${name}`, action: "modify", content: "class X\n{\n    int A;\n}\n", diff: "" }, "class X\n{\n}\n");
    });
    await inline.show(folder, a, { ask: false, focus: true, reveal: true });
    await inline.show(folder, b, { ask: false, focus: false, reveal: false });
    const front = () => path.basename(vscode.window.activeTextEditor?.document.uri.fsPath ?? "");
    assert.equal(front(), "GuideA.cs");
    assert.ok((await lenses(vscode.window.activeTextEditor!.document.uri)).some((l) => l.command?.command === "patogramer.nextFile"));
    await vscode.commands.executeCommand("patogramer.acceptBlockAtCursor");
    await waitFor(() => front() === "GuideB.cs", "the next file");
    await vscode.commands.executeCommand("patogramer.acceptFile");
    assert.equal(front(), "GuideB.cs");
  });

  await step("saving with undecided changes asks first (Ctrl+S) or warns (other ways)", async () => {
    const file = (name: string) => path.join(folder, "src", name);
    const [old, proposed] = ["class X\n{\n    int Old;\n}\n", "class X\n{\n    int A;\n    int B;\n}\n// end\n"];
    const disk = (name: string) => fs.readFileSync(file(name), "utf8").replace(/\r\n/g, "\n");
    const real = vscode.window.showWarningMessage;
    const asked: string[] = [];
    let answer: string | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vscode.window as any).showWarningMessage = async (text: string) => {
      asked.push(text);
      return answer;
    };
    const show = async (name: string) => {
      fs.writeFileSync(file(name), old);
      const doc = await vscode.workspace.openTextDocument(file(name));
      await inline.show(folder, new PendingChange({ path: `src/${name}`, action: "modify", content: proposed, diff: "" }, old), { ask: false, focus: true, reveal: true });
      return doc;
    };
    try {
      await show("Saved1.cs");
      await vscode.commands.executeCommand("patogramer.saveReviewed");
      assert.match(asked[0], /still has \d change/);
      assert.equal(disk("Saved1.cs"), old, "cancelling saves nothing");
      answer = "Keep all and save";
      await vscode.commands.executeCommand("patogramer.saveReviewed");
      assert.equal(disk("Saved1.cs"), proposed);
      const doc = await show("Saved2.cs");
      answer = "Discard all and save";
      await doc.save();
      await waitFor(() => disk("Saved2.cs") === old, "the file put right on disk");
      assert.match(asked.at(-1)!, /was saved with \d change/);
      assert.equal(asked.length, 3);
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (vscode.window as any).showWarningMessage = real;
    }
  });

  await step("the whole repository is read after saying what it takes, and the guide goes with the messages", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const window = vscode.window as any;
    const real = window.showInformationMessage;
    const said: Array<{ message: string; detail: string }> = [];
    let answer: string | undefined;
    window.showInformationMessage = async (message: string, options?: { detail?: string }) => {
      said.push({ message, detail: options?.detail ?? "" });
      return options?.detail ? answer : undefined;
    };
    try {
      await controller.learnProject();
      assert.match(said[0].message, /Read the whole repository/);
      assert.match(said[0].detail, /would take between .+ and .+ and about [\d.,]+ tokens/);
      assert.equal(fs.existsSync(path.join(folder, ".patogramer")), false, "nothing is written without a yes");
      answer = "Read it";
      await controller.learnProject();
      assert.match(fs.readFileSync(path.join(folder, ".patogramer", "root.md"), "utf8"), /`src\/Calc\.cs`/);
      assert.equal(state().guide.exists, true);
      assert.equal(state().guide.reading, false);
      await controller.learnProject();
      assert.match(said.at(-1)!.message, /up to date/);
    } finally {
      window.showInformationMessage = real;
    }
    // With the guide, a question needs no file. Its request carries the notes.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await controller.handle({ type: "includeActive", value: false });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = await controller.ensureConnected() as any;
    const stream = client.askStream;
    const sent: Array<{ files: unknown[]; guide?: string }> = [];
    client.askStream = (request: { files: unknown[]; guide?: string }, ...rest: unknown[]) => {
      sent.push(request);
      return stream.call(client, request, ...rest);
    };
    await controller.tabs.setMode("ask");
    await controller.messenger.run("What is this project?");
    assert.equal(state().history.at(-1).kind, "answer");
    assert.deepEqual(sent[0].files, []);
    assert.match(sent[0].guide!, /Calc\.cs/);
    await controller.handle({ type: "includeGuide", value: false });
    await controller.handle({ type: "explore", value: false });
    await controller.messenger.run("And now?");
    assert.equal(state().history.at(-1).kind, "answer", "nor without the guide");
    assert.deepEqual([sent.at(-1)!.files, sent.at(-1)!.guide], [[], undefined]);
    await controller.tabs.setMode("edit");
    await controller.messenger.run("Change something");
    assert.equal(state().history.at(-1).kind, "error", "a change does need one");
    await controller.tabs.setMode("ask");
    await controller.handle({ type: "includeGuide", value: true });
    await controller.handle({ type: "explore", value: true });
    await controller.handle({ type: "includeActive", value: true });
    client.askStream = stream;
  });
}

// Integration test inside a real VS Code (run with --extensionTestsPath). Uses demo mode: no server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { PendingChange } from "../core/proposal";
import type { DevFactoryExtension } from "../extension";

const results: string[] = [];

async function step(name: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
    results.push(`ok   ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}\n${(error as Error).stack ?? error}`);
    throw error;
  }
}

async function waitFor(check: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

const lenses = async (uri: vscode.Uri) => (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri)) ?? [];
const lf = (document: vscode.TextDocument) => document.getText().replace(/\r\n/g, "\n");

export async function run(): Promise<void> {
  const report = process.env.DEVFACTORY_ITEST_OUT;
  try {
    const extension = vscode.extensions.getExtension("devfactory-local.devfactory");
    assert.ok(extension, "the extension is loaded");
    const { controller } = (await extension.activate()) as DevFactoryExtension;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const state = () => controller.state() as any;
    const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
    const calc = vscode.Uri.file(path.join(folder, "src", "Calc.cs"));
    const original = fs.readFileSync(calc.fsPath, "utf8").replace(/\r\n/g, "\n");

    await step("demo mode connects", async () => {
      await vscode.workspace.getConfiguration("devfactory").update("demoMode", true, vscode.ConfigurationTarget.Global);
      await waitFor(() => state().connection.demo && state().connection.connected, "the demo connection");
    });

    const document = await vscode.workspace.openTextDocument(calc);
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(4, 4, 4, 20);
    await waitFor(() => state().context.active?.path === "src/Calc.cs", "the active file");

    await step("a proposal is shown in the file, as a green block with Keep and Discard", async () => {
      controller.setMode("edit");
      await controller.run("Make Add add");
      const lines = lf(document).split("\n");
      assert.match(lines[4], /^ {4}\/\/ DevFactory demo: .*\(Make Add add\)$/);
      assert.equal(lines.length, original.split("\n").length + 1);
      const change = state().proposal.changes[0];
      assert.equal(change.blocks, 1);
      const found = await lenses(calc);
      assert.deepEqual(found.map((l) => l.command?.command).filter(Boolean).sort(), ["devfactory.acceptBlock", "devfactory.acceptFile", "devfactory.rejectBlock", "devfactory.rejectFile"]);
      assert.equal(found.find((l) => l.command?.command === "devfactory.acceptBlock")?.range.start.line, 4);
      assert.ok(document.isDirty, "the file is changed in the editor, not saved");
      // The editor title has Keep all / Discard all while the file has changes to decide.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const inline = (controller as any).inline;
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
      await controller.run("Try again");
      assert.equal(state().proposal.changes[0].blocks, 1);
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand("devfactory.acceptFile"); // the ✓ button in the editor title
      assert.match(lf(document), /\(Try again\)/);
      assert.equal(lf(document).split("DevFactory demo").length - 1, 1);
      assert.equal(state().proposal.changes[0].status, "applied");
    });

    await step("with Accept everything, the change is written at once, with no blocks", async () => {
      await controller.setProposalMode("auto");
      assert.equal(state().proposalMode, "auto");
      await controller.run("Accept it all");
      assert.match(lf(document), /\(Accept it all\)/);
      assert.equal(lf(document).split("DevFactory demo").length - 1, 1, "the demo comment is replaced, not added twice");
      assert.equal(state().proposal.changes[0].status, "applied");
      assert.equal(state().proposal.changes[0].blocks, null);
      assert.equal((await lenses(calc)).length, 0);
      await controller.setProposalMode("review");
    });

    await step("the chat keeps every message", async () => {
      const history = state().history;
      assert.deepEqual(history.map((e: { role: string; kind?: string }) => e.kind ?? e.role), ["user", "proposal", "user", "proposal", "user", "proposal"]);
      assert.deepEqual(history[0].files, ["src/Calc.cs"]);
      assert.equal(history[5].live, true);
      assert.equal(history[1].live, false);
    });

    const shapes = vscode.Uri.file(path.join(folder, "src", "Shapes.cs"));
    const before = ["class Shapes", "{", "    int Sides = 3;", "    int Old() => 0;", "    // keep", "    int Gone() => 1;", "}", ""].join("\n");
    const after = ["// header", "class Shapes", "{", "    int Sides = 4;", "    // keep", "}", ""].join("\n");
    fs.writeFileSync(shapes.fsPath, before);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inline = (controller as any).inline;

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
      await controller.addOpenFiles();
      const files = state().context.files.map((f: { path: string }) => f.path).sort();
      assert.ok(files.includes("src/Calc.cs") && files.includes("src/Shapes.cs"), files.join(", "));
    });

    await step("the lightbulb on an error offers DevFactory: fix, which proposes a change", async () => {
      await vscode.window.showTextDocument(document);
      const diagnostics = vscode.languages.createDiagnosticCollection("itest");
      const range = new vscode.Range(5, 4, 5, 20);
      diagnostics.set(calc, [new vscode.Diagnostic(range, "Add subtracts instead of adding", vscode.DiagnosticSeverity.Error)]);
      const actions = (await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", calc, range)) ?? [];
      const fix = actions.find((a) => a.title.startsWith("DevFactory: fix"));
      assert.ok(fix, actions.map((a) => a.title).join(" | "));
      assert.ok(actions.some((a) => a.title.startsWith("DevFactory: explain")));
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
      await controller.undoRound(proposal.id, false);
      assert.equal(lf(document), (controller as unknown as { itestBefore: string }).itestBefore);
      assert.match(state().history.at(-1).text, /^Round undone: 1 file/);
    });

    await step("answers appear while they are written", async () => {
      controller.setMode("ask");
      let seen = false;
      const running = controller.run("What does Add do?");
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
      await vscode.workspace.getConfiguration("devfactory").update("checkCommand", "node -e \"console.log('3 tests, 1 failed'); process.exit(2)\"", vscode.ConfigurationTarget.Global);
      await controller.runCheck();
      const check = state().history.at(-1);
      assert.equal(check.kind, "check");
      assert.equal(check.exitCode, 2);
      assert.match(check.output, /1 failed/);
      await controller.fixCheck(check.id);
      const message = state().history.filter((e: { role: string }) => e.role === "user").at(-1);
      assert.match(message.text, /^Fix what makes node/);
      assert.ok(message.files.some((f: string) => f.startsWith("output of node")), message.files.join(", "));
      assert.equal(state().history.at(-1).kind, "proposal");
    });

    await step("conversations: a new one starts empty, search finds the old one, export writes Markdown", async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const history = (controller as any).history;
      const first = history.current.id;
      await controller.newConversation();
      assert.equal(state().history.length, 0);
      assert.equal(state().thread.count, 2);
      assert.equal(lf(document).split("DevFactory demo").length - 1, 1, "the blocks of the old conversation were withdrawn");
      const [match] = history.search("make add ADD");
      assert.equal(match.thread.id, first);
      history.switchTo(first);
      await controller.exportConversation();
      const exported = vscode.window.activeTextEditor!.document;
      assert.equal(exported.languageId, "markdown");
      assert.match(exported.getText(), /^# Make Add add\n[\s\S]*## DevFactory/);
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    });

    await step("the commit message is written from the staged changes", async () => {
      await vscode.window.showTextDocument(document);
      await document.save();
      execFileSync("git", ["init", "-q"], { cwd: folder });
      execFileSync("git", ["add", "src/Calc.cs"], { cwd: folder });
      await controller.commitMessage();
      const answer = state().history.at(-1);
      assert.equal(answer.kind, "answer", JSON.stringify(answer));
      assert.match(answer.text, /^For the staged changes:\n\n```\nUpdate Calc.cs\n\n- src\/Calc.cs: \+\d+ -0\n```$/);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const repo = vscode.extensions.getExtension<any>("vscode.git")?.exports?.getAPI?.(1)?.repositories?.[0];
      const written = repo ? repo.inputBox.value : await vscode.env.clipboard.readText();
      assert.match(written, /^Update Calc.cs/);
    });
  } finally {
    if (report) {
      fs.writeFileSync(report, results.join("\n") + "\n");
    }
    await vscode.workspace.getConfiguration("devfactory").update("demoMode", undefined, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration("devfactory").update("proposalMode", undefined, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration("devfactory").update("checkCommand", undefined, vscode.ConfigurationTarget.Global);
  }
}

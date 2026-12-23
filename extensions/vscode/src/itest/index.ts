// Integration test inside a real VS Code (run with --extensionTestsPath). Uses demo mode: no server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Thread } from "../core/history";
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
    const { controller, inlineChat } = (await extension.activate()) as DevFactoryExtension;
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
      assert.equal(lf(document).split("Patogramer demo").length - 1, 1);
      assert.equal(state().proposal.changes[0].status, "applied");
    });

    await step("with Accept everything, the change is written at once, with no blocks", async () => {
      await controller.setProposalMode("auto");
      assert.equal(state().proposalMode, "auto");
      await controller.run("Accept it all");
      assert.match(lf(document), /\(Accept it all\)/);
      assert.equal(lf(document).split("Patogramer demo").length - 1, 1, "the demo comment is replaced, not added twice");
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
      await controller.addOpenFiles();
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
      assert.equal(lf(document).split("Patogramer demo").length - 1, 1, "the blocks of the old conversation were withdrawn");
      const [match] = history.search("make add ADD");
      assert.equal(match.thread.id, first);
      history.switchTo(first);
      await controller.exportConversation();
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
      await controller.commitMessage();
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
      await vscode.commands.executeCommand("devfactory.inlineChat");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const threads: Set<vscode.CommentThread> = (inlineChat as any).threads;
      assert.equal(threads.size, 1);
      const thread = [...threads][0];
      assert.equal(thread.range?.start.line, 4);
      await vscode.commands.executeCommand("devfactory.inlineChat.ask", { thread, text: "What does this do?" });
      assert.equal(thread.comments.length, 2);
      assert.equal(thread.comments[0].body, "What does this do?");
      const answer = thread.comments[1].body;
      assert.ok(typeof answer !== "string" && answer.value.length > 20, String(answer));
      await vscode.commands.executeCommand("devfactory.inlineChat.change", { thread, text: "Make Add add" });
      assert.equal(thread.comments.length, 4);
      assert.match((thread.comments[3].body as vscode.MarkdownString).value, /Alt\+Y/);
      assert.ok((await lenses(calc)).some((l) => l.command?.command === "devfactory.acceptBlock"), "Keep/Discard in the file");
      await vscode.commands.executeCommand("devfactory.rejectFile", calc.toString());
      await waitFor(() => lf(doc) === original, "the proposal discarded");
      await vscode.commands.executeCommand("devfactory.inlineChat.close", thread);
      assert.equal(threads.size, 0);
    });

    await step("changing file: the next message is about the open file, and proposes there", async () => {
      await controller.newConversation();
      controller.setMode("edit");
      const one = vscode.Uri.file(path.join(folder, "src", "One.cs"));
      const two = vscode.Uri.file(path.join(folder, "src", "Two.cs"));
      fs.writeFileSync(one.fsPath, "class One\n{\n}\n");
      fs.writeFileSync(two.fsPath, "class Two\n{\n}\n");
      const has = async (uri: vscode.Uri) => lf(await vscode.workspace.openTextDocument(uri)).includes("Patogramer demo");

      const first = await vscode.window.showTextDocument(one);
      first.selection = new vscode.Selection(1, 0, 1, 1);
      await waitFor(() => state().context.active?.path === "src/One.cs", "One.cs");
      await controller.run("change one");
      assert.ok(await has(one));

      await vscode.window.showTextDocument(two);
      await waitFor(() => state().context.active?.path === "src/Two.cs", "Two.cs");
      await controller.run("change two");
      assert.ok(await has(two), "the change is in the open file");
      assert.ok(await has(one), "the undecided change of the other file is still there");
      assert.match(state().history.at(-1).summary, /Two\.cs/);
      assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), two.toString(), "the open file stays in front");
      assert.equal(state().history.at(-2).files[0], "src/Two.cs");

      const cancelled = controller.run("never mind");
      await new Promise((r) => setTimeout(r, 250)); // the demo takes 600 ms
      controller.cancel();
      await cancelled;
      assert.equal(state().history.at(-1).kind, "note");
      assert.ok((await has(one)) && (await has(two)), "cancelling puts the undecided changes back");
      assert.ok(controller.blocksLeft() >= 2);

      await controller.discardAll();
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
      await controller.run("change three");
      assert.ok(lf(doc).includes("Patogramer demo"), JSON.stringify(state().history.at(-1)));
      const entry = state().history.at(-1).id;
      await controller.applyAll();
      assert.ok(lf(doc).includes("Patogramer demo"));
      await vscode.window.showTextDocument(document); // undoing works from any file
      await controller.undoRound(entry, false);
      assert.equal(lf(doc), "class Three\n{\n}\n");
    });

    await step("a chat can be deleted from the panel, with its undecided changes", async () => {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "Two.cs")));
      await controller.newConversation();
      await controller.run("to be deleted");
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
        await controller.newConversation();
        await controller.setProposalMode(mode);
        await vscode.window.showTextDocument(doc);
        await waitFor(() => state().context.active?.path === ".github/workflows/tests.yml", "tests.yml");
        await controller.run(`change CI in ${mode}`);
        const [change] = state().proposal.changes;
        assert.deepEqual([change.sensitive, change.status, change.blocks], [true, "pending", 1], JSON.stringify(change));
        assert.ok(lf(doc).includes("Patogramer demo"), "the change is in the editor");
        assert.equal(fs.readFileSync(ci.fsPath, "utf8"), yml, "and not on disk");
        assert.ok((await lenses(ci)).some((l) => l.command?.title.includes("Sensitive file")), "with a warning");
        await controller.discardAll();
        assert.equal(lf(doc), yml);
      }
      await controller.setProposalMode("review");
      try {
        // With auto save it would reach the disk before the decision: the diff opens instead, and the panel says why.
        await files.update("autoSave", "afterDelay", vscode.ConfigurationTarget.Global);
        await controller.newConversation();
        await vscode.window.showTextDocument(doc);
        await controller.run("change CI with auto save");
        const [change] = state().proposal.changes;
        assert.equal(change.blocks, null);
        assert.match(change.note, /auto save is on/);
        assert.equal(lf(doc), yml);
        await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, "the diff");
        await controller.discardAll();
      } finally {
        await files.update("autoSave", undefined, vscode.ConfigurationTarget.Global);
      }
    });

    const entries = () => state().history as { id: string; role: string; kind?: string; text?: string; mode?: string; files?: string[]; retry?: boolean; doable?: boolean }[];

    await step("a cancelled message can be sent again, in place of it", async () => {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "One.cs")));
      await waitFor(() => state().context.active?.path === "src/One.cs", "One.cs");
      await controller.newConversation();
      controller.setMode("edit");
      const running = controller.run("send me twice");
      await new Promise((r) => setTimeout(r, 200)); // the demo takes 600 ms
      controller.cancel();
      await running;
      assert.equal(entries().at(-1)!.retry, true);
      controller.setMode("ask");
      await controller.handle({ type: "retry" });
      assert.deepEqual(entries().map((e) => e.kind ?? `${e.mode}: ${e.text}`), ["edit: send me twice", "proposal"]);
      await controller.handle({ type: "retry" });
      assert.equal(entries().length, 2, "nothing to send again");
      await controller.discardAll();
    });

    await step("a follow-up question carries what was said before, and a new chat starts clean", async () => {
      await controller.newConversation();
      controller.setMode("ask");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const client = (controller as any).connection.client;
      const real = client.askStream;
      const questions: string[] = [];
      client.askStream = function (request: { question: string }, ...rest: unknown[]) {
        questions.push(request.question);
        return real.call(this, request, ...rest);
      };
      try {
        await controller.run("What is One for?");
        await controller.run("And why?");
        await controller.newConversation();
        await controller.run("Something else");
      } finally {
        client.askStream = real;
      }
      assert.ok(!questions[0].includes("Earlier in this conversation"));
      assert.match(questions[1], /^And why\?\n[^]*Earlier in this conversation[^]*Developer: What is One for\?\n\nYou: /);
      assert.ok(!questions[1].includes("Developer: And why?"));
      assert.ok(!questions[2].includes("Earlier in this conversation"));
    });

    await step("an answer can be turned into a change, in the file it was about", async () => {
      await controller.newConversation();
      controller.setMode("ask");
      await controller.run("How do I improve this?");
      const answer = entries().at(-1)!;
      assert.equal(answer.doable, true);
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "Two.cs")));
      await waitFor(() => state().context.active?.path === "src/Two.cs", "Two.cs");
      await controller.handle({ type: "doIt", id: answer.id });
      assert.equal(entries().at(-1)!.kind, "proposal", JSON.stringify(entries().at(-1)));
      assert.deepEqual(entries().at(-2)!.files, ["src/One.cs", "your answer"]);
      assert.equal(state().proposal.changes[0].path, "src/One.cs");
      await controller.discardAll();
    });

    await step("files named in an answer, and the attached ones, open at their line", async () => {
      await controller.newConversation();
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "One.cs")));
      await waitFor(() => state().context.active?.path === "src/One.cs", "One.cs");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const client = (controller as any).connection.client;
      const real = client.askStream;
      client.askStream = async () => ({ answer: "See `src/Two.cs:2`, One.cs and src/Missing.cs:4.", tokens: 0 });
      try {
        controller.setMode("ask");
        await controller.run("Where?");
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
      await controller.newConversation();
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "One.cs")));
      const kinds = (chat: Thread) => chat.entries.map((e) => (e.role === "user" ? "user" : e.kind));
      for (const [mode, reply] of [["ask", "answer"], ["edit", "proposal"]] as const) {
        controller.setMode(mode);
        const running = controller.run("Asked in the first chat");
        const first = controller.history.current;
        await controller.newConversation();
        const second = controller.history.current;
        await running;
        assert.notEqual(first.id, second.id);
        assert.deepEqual(kinds(first), ["user", reply]);
        assert.deepEqual(kinds(second), []);
      }
      await vscode.commands.executeCommand("devfactory.rejectFile");
    });

    await step("the welcome's buttons send their message", async () => {
      await controller.newConversation();
      await controller.handle({ type: "starter", action: "explain" });
      assert.match(entries()[0].text!, /^Explain what this code does/);
      assert.equal(entries().at(-1)!.kind, "answer");
      await controller.newConversation();
      await controller.handle({ type: "starter", action: "tests" });
      assert.equal(entries().at(-1)!.kind, "proposal");
      await controller.discardAll();
    });

    await step("deciding the last change of a file goes on to the next one", async () => {
      const [a, b] = ["GuideA.cs", "GuideB.cs"].map((name) => {
        fs.writeFileSync(path.join(folder, "src", name), "class X\n{\n}\n");
        return new PendingChange({ path: `src/${name}`, action: "modify", content: "class X\n{\n    int A;\n}\n", diff: "" }, "class X\n{\n}\n");
      });
      await inline.show(folder, a, { ask: false, focus: true, reveal: true });
      await inline.show(folder, b, { ask: false, focus: false, reveal: false });
      const front = () => path.basename(vscode.window.activeTextEditor?.document.uri.fsPath ?? "");
      assert.equal(front(), "GuideA.cs");
      assert.ok((await lenses(vscode.window.activeTextEditor!.document.uri)).some((l) => l.command?.command === "devfactory.nextFile"));
      await vscode.commands.executeCommand("devfactory.acceptBlockAtCursor");
      await waitFor(() => front() === "GuideB.cs", "the next file");
      await vscode.commands.executeCommand("devfactory.acceptFile");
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
        await vscode.commands.executeCommand("devfactory.saveReviewed");
        assert.match(asked[0], /still has \d change/);
        assert.equal(disk("Saved1.cs"), old, "cancelling saves nothing");
        answer = "Keep all and save";
        await vscode.commands.executeCommand("devfactory.saveReviewed");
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

    // Optional: pictures of the proposal colors in several themes (DEVFACTORY_SHOTS=folder; shots.ps1 takes them).
    const shots = process.env.DEVFACTORY_SHOTS;
    if (shots) {
      const sample = ["class Shapes", "{", "    int Sides = 3;", "    int Old() => 0;", "    // keep", "    int Gone() => 1;", "    int Area() => Sides * 2;", "}", ""].join("\n");
      const proposed = ["// Shapes with any number of sides", "class Shapes", "{", "    int Sides = 4;", "    // keep", "    int Area() => Sides * 2;", "    int Perimeter(int side) => Sides * side;", "}", ""].join("\n");
      fs.writeFileSync(path.join(folder, "src", "Sample.cs"), sample);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const pending = new PendingChange({ path: "src/Sample.cs", action: "modify", content: proposed, diff: "" }, sample);
      await inline.show(folder, pending, { ask: false, focus: true, reveal: true });
      for (const command of ["workbench.action.closeSidebar", "workbench.action.closePanel", "workbench.action.closeAuxiliaryBar", "notifications.clearAll"]) {
        await vscode.commands.executeCommand(command).then(undefined, () => undefined);
      }
      if (process.env.DEVFACTORY_SHOTS_CHAT) {
        const sampleEditor = vscode.window.activeTextEditor!;
        sampleEditor.selection = new vscode.Selection(6, 0, 6, 10);
        const thread = inlineChat.open(sampleEditor)!;
        await vscode.commands.executeCommand("devfactory.inlineChat.ask", { thread, text: "What does Area return?" });
      }
      const themes = process.env.DEVFACTORY_SHOTS_CHAT ? ["Dark Modern", "Light Modern"] : ["Dark Modern", "Light Modern", "Default High Contrast", "Default High Contrast Light", "Monokai", "Solarized Light", "Solarized Dark", "Abyss", "Kimbie Dark", "Quiet Light"];
      for (const [i, theme] of themes.entries()) {
        await vscode.workspace.getConfiguration("workbench").update("colorTheme", theme, vscode.ConfigurationTarget.Global);
        await new Promise((r) => setTimeout(r, 1200));
        fs.writeFileSync(path.join(shots, `ready-${i}.txt`), theme);
        await waitFor(() => fs.existsSync(path.join(shots, `shot-${i}.png`)), `the picture of ${theme}`, 20_000).catch(() => undefined);
      }
      fs.writeFileSync(path.join(shots, "done.txt"), "");
      await vscode.workspace.getConfiguration("workbench").update("colorTheme", undefined, vscode.ConfigurationTarget.Global);
    }
  } finally {
    if (report) {
      fs.writeFileSync(report, results.join("\n") + "\n");
    }
    await vscode.workspace.getConfiguration("devfactory").update("demoMode", undefined, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration("devfactory").update("proposalMode", undefined, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration("devfactory").update("checkCommand", undefined, vscode.ConfigurationTarget.Global);
  }
}

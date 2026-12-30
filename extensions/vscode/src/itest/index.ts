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

let debug: () => unknown = () => "";
const STEP_MS = 60_000;

async function step(name: string, action: () => Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    // One that waits for ever says so, instead of leaving the window open.
    await Promise.race([action(), new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("it does not end")), STEP_MS)))]);
    results.push(`ok   ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}\n${JSON.stringify(debug()).slice(-2500)}\n${(error as Error).stack ?? error}`);
    throw error;
  } finally {
    clearTimeout(timer);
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
    const { controller, inlineChat, nextEdits } = (await extension.activate()) as DevFactoryExtension;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const state = () => controller.state() as any;
    debug = () => { const { prompt, busy, history, proposal, error, status } = state(); return { proposal, error, status, busy, history: history.slice(-3), prompt }; };
    const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
    const calc = vscode.Uri.file(path.join(folder, "src", "Calc.cs"));
    const original = fs.readFileSync(calc.fsPath, "utf8").replace(/\r\n/g, "\n");

    await step("demo mode connects", async () => {
      await vscode.workspace.getConfiguration("devfactory").update("demoMode", true, vscode.ConfigurationTarget.Global);
      await waitFor(() => state().connection.demo && state().connection.connected, "the demo connection");
    });

    await step("the first steps show until they are done", async () => {
      assert.deepEqual(state().firstSteps, { connected: true, asked: false, kept: false });
    });

    const document = await vscode.workspace.openTextDocument(calc);
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(4, 4, 4, 20);
    await waitFor(() => state().context.active?.path === "src/Calc.cs", "the active file");

    await step("a proposal is shown in the file, as a green block with Keep and Discard", async () => {
      await controller.setMode("edit");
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
      await controller.run("Try again");
      assert.equal(state().proposal.changes[0].blocks, 1);
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand("devfactory.acceptFile"); // the ✓ button in the editor title
      assert.match(lf(document), /\(Try again\)/);
      assert.equal(lf(document).split("Patogramer demo").length - 1, 1);
      assert.equal(state().proposal.changes[0].status, "applied");
      assert.equal(state().firstSteps, undefined, "asked and kept: done");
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
    const inline = (controller as any).proposals.inline;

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
      await controller.setMode("ask");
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
      await controller.setMode("edit");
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

    const entries = () => state().history as { id: string; role: string; kind?: string; text?: string; mode?: string; files?: string[]; retry?: boolean; doable?: boolean; rating?: boolean }[];

    await step("a cancelled message can be sent again, in place of it", async () => {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder, "src", "One.cs")));
      await waitFor(() => state().context.active?.path === "src/One.cs", "One.cs");
      await controller.newConversation();
      await controller.setMode("edit");
      const running = controller.run("send me twice");
      await new Promise((r) => setTimeout(r, 200)); // the demo takes 600 ms
      controller.cancel();
      await running;
      assert.equal(entries().at(-1)!.retry, true);
      await controller.setMode("ask");
      await controller.handle({ type: "retry" });
      assert.deepEqual(entries().map((e) => e.kind ?? `${e.mode}: ${e.text}`), ["edit: send me twice", "proposal"]);
      await controller.handle({ type: "retry" });
      assert.equal(entries().length, 2, "nothing to send again");
      await controller.discardAll();
    });

    await step("a follow-up question carries what was said before, and a new chat starts clean", async () => {
      await controller.newConversation();
      await controller.setMode("ask");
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
      await controller.setMode("ask");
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
        await controller.setMode("ask");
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
        await controller.setMode(mode);
        const running = controller.run("Asked in the first chat");
        const first = controller.history.current;
        await controller.newConversation();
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
          await controller.newConversation();
          assert.ok(!lf(one).includes("Patogramer demo"));
          await controller.handle({ type: "openConversation", id: first.id });
          await controller.discardAll();
          assert.ok(!lf(one).includes("Patogramer demo"));
        }
      }
    });

    await step("one chat works while another one answers", async () => {
      await controller.newConversation();
      await controller.setMode("edit");
      const first = controller.history.current;
      const working = controller.run("Slow change");
      await controller.newConversation();
      assert.equal(state().busy, "");
      assert.deepEqual(state().elsewhere.map((o: { id: string; title: string }) => [o.id, o.title]), [[first.id, "Slow change"]]);
      await controller.setMode("ask");
      await Promise.all([working, controller.run("Meanwhile")]);
      assert.deepEqual(entries().map((e) => e.kind ?? e.text), ["Meanwhile", "answer"]);
      assert.deepEqual(state().elsewhere, []);
      await controller.handle({ type: "openConversation", id: first.id });
      assert.equal(state().proposal.changes[0].status, "pending");
      await controller.discardAll();
    });

    await step("undoing a round keeps what was changed later in other lines", async () => {
      const file = path.join(folder, "src", "Later.cs");
      fs.writeFileSync(file, "class Later\n{\n    int a;\n    int b;\n    int c;\n    int d;\n}\n");
      const doc = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(doc);
      await waitFor(() => state().context.active?.path === "src/Later.cs", "Later.cs");
      await controller.newConversation();
      await controller.setMode("edit");
      await controller.run("to be undone");
      const { id } = entries().at(-1)!;
      await controller.applyAll();
      const edit = new vscode.WorkspaceEdit();
      const line = lf(doc).split("\n").indexOf("    int d;");
      edit.insert(doc.uri, new vscode.Position(line, 0), "    int later;\n");
      await vscode.workspace.applyEdit(edit);
      await controller.undoRound(id, false);
      assert.equal(lf(doc), "class Later\n{\n    int a;\n    int b;\n    int c;\n    int later;\n    int d;\n}\n");
      await doc.save();
    });

    await step("what a review found can be fixed from it, one by one or all", async () => {
      await controller.newConversation();
      const finding = (name: string) => ({ path: `src/${name}.cs`, line: 1, severity: "warning", message: `wrong in ${name}` });
      const { id } = controller.history.add({ role: "assistant", kind: "review", source: "x", summary: "x", findings: [finding("One"), finding("Two")], root: folder });
      const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      const propose = client.propose.bind(client);
      const sent: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      client.propose = (request: unknown, signal: AbortSignal) => (sent.push(request), propose(request, signal));
      try {
        await controller.handle({ type: "fixFindings", id, index: 1 });
        assert.deepEqual(sent[0].files.map((f: { path: string }) => f.path), ["src/Two.cs"]);
        assert.match(sent[0].instruction, /src\/Two\.cs:1 \(warning\): wrong in Two/);
        await controller.handle({ type: "fixFindings", id });
        assert.match(sent[1].instruction, /wrong in One/);
        assert.doesNotMatch(sent[1].instruction.split("found this")[1], /wrong in Two/);
        assert.deepEqual(state().history[0].asked, [1, 0]);
      } finally {
        delete client.propose;
        await controller.discardAll();
      }
    });

    await step("the rules and commands of the team, and the usage, have their pages", async () => {
      await controller.handle({ type: "page", page: "team" });
      assert.deepEqual(state().page.items.map((i: { name: string }) => i.name), ["tests", "new-endpoint"]);
      const saved = new Promise<string>((resolve) => controller.onDidPost((m) => resolve(m.type)));
      await controller.handle({ type: "saveTeam", kind: "command", name: "Say Hello", text: "Say hello to {input}", mode: "ask", here: true, isNew: true });
      assert.equal(await saved, "teamSaved");
      assert.deepEqual(state().commands.map((c: { name: string }) => c.name), ["new-endpoint", "say-hello"]);
      await controller.handle({ type: "saveTeam", kind: "command", name: "say-hello", text: "x", mode: "ask", here: false, isNew: true });
      assert.match(state().page.error, /already one/);
      await controller.handle({ type: "page", page: "usage" });
      assert.equal(state().page.report.users.length, 3);
      await controller.handle({ type: "usage", from: "2026-01-01", to: "2026-01-02", everybody: false });
      assert.equal(state().page.report.users, undefined);
      assert.equal(state().page.report.to, "2026-01-02");
      await controller.handle({ type: "page", page: "" });
      assert.equal(state().page, undefined);

      await controller.newConversation();
      await controller.setMode("edit");
      const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      const stream = client.askStream.bind(client);
      const asked: string[] = [];
      client.askStream = (request: { question: string }, ...more: unknown[]) => (asked.push(request.question), stream(request, ...more));
      try {
        await controller.run("/say-hello the ducks");
      } finally {
        delete client.askStream;
      }
      assert.match(asked[0], /^Say hello to the ducks/);
      assert.deepEqual([entries()[0].mode, entries()[0].text, state().mode], ["ask", "/say-hello the ducks", "edit"]);
    });

    await step("an answer is rated, and the model and the notice of a new version are chosen in the panel", async () => {
      await controller.newConversation();
      await controller.run("What does it do?", undefined, "ask");
      const answer = () => entries().at(-1)!;
      const count = async () => (await controller.connection.client!.usage("2026-01-01", "2026-01-02", true)).ratings!.find((r) => r.kind === "ask")!;
      const before = await count();
      await controller.handle({ type: "rate", id: answer().id, good: false });
      assert.equal(state().rates && answer().rating, false);
      await controller.handle({ type: "rate", id: answer().id, good: true });
      assert.deepEqual(await count(), { ...before, good: before.good + 1 });
      await controller.handle({ type: "rate", id: answer().id, good: true });
      assert.equal(answer().rating, undefined, "the same one again takes it back");
      assert.deepEqual(await count(), before);
      await controller.handle({ type: "rate", id: entries()[0].id, good: true });
      assert.equal(entries()[0].rating, undefined, "only the answers");

      assert.deepEqual([state().model.available, state().model.chosen], [true, "strong"]);
      await controller.handle({ type: "setting", name: "model", value: "fast" });
      assert.equal(state().model.chosen, "fast");
      await controller.handle({ type: "setting", name: "model", value: "strong" });

      assert.equal(state().update, undefined);
      controller.connection.who!.extensions = { vscode: { version: "99.0.0", notes: { en: ["Ducks"] } }, url: "https://example.com/" };
      assert.deepEqual([state().update.version, state().update.notes], ["99.0.0", ["Ducks"]]);
      await controller.handle({ type: "dismissUpdate" });
      assert.equal(state().update, undefined);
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

    await step("the function with the cursor has its buttons, and they send only it", async () => {
      await controller.newConversation();
      const uri = vscode.Uri.file(path.join(folder, "src", "ducks.ts"));
      fs.writeFileSync(uri.fsPath, "export function quack(times: number) {\n  return times;\n}\n\nexport function swim() {\n  return 1;\n}\n\nconst pond = 3;\n");
      const shown = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
      const found = async () => (await lenses(uri)).filter((l) => l.command?.command.startsWith("devfactory.function"));
      const configuration = () => vscode.workspace.getConfiguration("devfactory");
      const at = async (line: number, count: number) => {
        shown.selection = new vscode.Selection(line, 0, line, 0);
        for (let i = 0; i < 100 && (await found()).length !== count; i++) {
          await new Promise((r) => setTimeout(r, 200)); // the TypeScript extension is starting
        }
        return (await found()).map((l) => l.range.start.line);
      };
      assert.deepEqual(await at(5, 4), [4, 4, 4, 4]);
      assert.deepEqual(await at(8, 0), []);
      await configuration().update("functionButtons", "all", vscode.ConfigurationTarget.Global);
      assert.deepEqual(new Set(await at(8, 8)), new Set([0, 4]));
      const explain = (await found())[0].command!;
      await vscode.commands.executeCommand(explain.command, ...explain.arguments!);
      assert.match(entries()[0].text!, /^Explain what this code does/);
      assert.deepEqual([shown.selection.start.line, shown.selection.end.line], [0, 2]);
      const fix = (await found())[2].command!;
      await vscode.commands.executeCommand(fix.command, ...fix.arguments!);
      assert.equal(entries().filter((e) => e.role === "user").at(-1)!.text, "Look for bugs in quack and fix them.");
      assert.deepEqual(await at(5, 0), [], "while there are changes to decide, only their buttons");
      await controller.discardAll();
      await configuration().update("functionButtons", "off", vscode.ConfigurationTarget.Global);
      assert.deepEqual(await at(5, 0), []);
      await configuration().update("functionButtons", undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      fs.rmSync(uri.fsPath);
      await vscode.window.showTextDocument(document);
    });

    await step("a command that fails is explained or fixed with a click, once", async () => {
      await controller.newConversation();
      const terminal = controller.context.terminal;
      const fail = () => (terminal.last = { command: "npm test", exitCode: 1, output: "Error: no ducks", time: Date.now() });
      fail();
      assert.deepEqual([state().failure.command, state().failure.help], ["npm test", true]);
      await controller.handle({ type: "explainFailure" });
      assert.deepEqual([entries()[0].mode, entries()[0].text], ["ask", "Explain why npm test fails and how to fix it."]);
      assert.equal(state().failure, undefined);
      await new Promise((r) => setTimeout(r, 5));
      fail();
      await controller.handle({ type: "fixFailure" });
      assert.equal(entries().at(-1)!.kind, "proposal");
      await controller.discardAll();
      await new Promise((r) => setTimeout(r, 5));
      fail();
      await controller.handle({ type: "dismissFailure" });
      assert.equal(state().failure, undefined);
      terminal.forget();
    });

    await step("the managers see the summary of the week, and go back to the one before", async () => {
      await controller.handle({ type: "page", page: "summary" });
      const { week, weeksAgo } = state().page;
      assert.deepEqual([weeksAgo, week.near.length, week.before.people], [0, 1, 2]);
      await controller.handle({ type: "week", weeks: 1 });
      assert.ok(state().page.week.to < week.from);
      await controller.handle({ type: "page", page: "" });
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
      await controller.setMode("ask");
      await controller.run("What is this project?");
      assert.equal(state().history.at(-1).kind, "answer");
      assert.deepEqual(sent[0].files, []);
      assert.match(sent[0].guide!, /Calc\.cs/);
      await controller.handle({ type: "includeGuide", value: false });
      await controller.handle({ type: "explore", value: false });
      await controller.run("And now?");
      assert.equal(state().history.at(-1).kind, "error", "without the guide it does need one");
      await controller.handle({ type: "includeGuide", value: true });
      await controller.handle({ type: "explore", value: true });
      await controller.handle({ type: "includeActive", value: true });
      client.askStream = stream;
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type Reply = { answer?: string; calls?: any[] };
    /** Runs a task with an agent that says and does what the script tells, and answers what it asks. */
    const runAgentTask = async (task: string, script: Array<Reply | ((request: { steps: Array<{ results: Array<{ text: string }> }> }) => Reply)>, answers: Array<{ value: string; text?: string }> = [], helper?: (request: any) => Reply) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const client = await controller.ensureConnected() as any;
      const stream = client.agentStream;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const requests: any[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts: any[] = [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      client.agentStream = async (request: any) => {
        if (request.activity === "helper" && helper) {
          return { answer: "", tokens: 1, ...helper(request) };
        }
        requests.push(structuredClone(request));
        const next = script.shift() ?? { answer: "Done." };
        return { answer: "", tokens: 10, ...(typeof next === "function" ? next(request) : next) };
      };
      const watching = setInterval(() => {
        const { prompt } = state();
        if (prompt && answers.length) {
          prompts.push(prompt);
          void controller.handle({ type: "answer", id: prompt.id, ...answers.shift()! });
        }
      }, 50);
      try {
        await controller.setMode("agent");
        await controller.run(task);
        return { requests, prompts, last: (n: number) => requests.at(-1).steps.at(n).results.map((r: { text: string }) => r.text) };
      } finally {
        clearInterval(watching);
        client.agentStream = stream;
      }
    };
    const act = (name: string, args: object = {}) => ({ id: `${name}-${Math.random()}`, name, arguments: args });
    const config = () => vscode.workspace.getConfiguration("devfactory");
    await config().update("agentReview", false, vscode.ConfigurationTarget.Global); // the demo always finds something: see its own step

    await step("the agent asks for permission, works in a copy and leaves its changes to decide", async () => {
      await controller.newConversation();
      const target = path.join(folder, "src", "agent.ts");
      const other = path.join(folder, "src", "agentUse.ts");
      fs.writeFileSync(path.join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions: { module: "commonjs" }, include: ["src"] }));
      fs.writeFileSync(path.join(folder, "src", "agent.md"), "See oldName.\n");
      fs.writeFileSync(target, "export function oldName() { return 1; }\n");
      fs.writeFileSync(other, "import { oldName } from \"./agent\";\nexport const x = oldName();\n");
      await controller.setAgentPermissions("ask");
      await controller.setAgentPlan(false);
      await config().update("checkCommand", "git --version", vscode.ConfigurationTarget.Workspace);
      const { requests, prompts, last } = await runAgentTask("Rename it", [
        { calls: [act("update_plan", { steps: [{ text: "Rename", status: "doing" }] }), act("ask_developer", { question: "Which name?", options: ["newName", "other"] })] },
        { calls: [act("rename_symbol", { path: "src/agent.ts", line: 1, name: "oldName", new_name: "newName" })] },
        { calls: [act("run_command", { command: "git status --short", reason: "To see it" }), act("remember", { note: "Names in camelCase" })] },
        { calls: [act("list_problems"), act("write_file", { path: "src/more.ts", content: "export {};\n" })] },
        { answer: "Renamed." },
      ], [{ value: "newName" }, { value: "always" }, { value: "no", text: "use the other" }, { value: "no" }, { value: "once" }]);
      assert.deepEqual(prompts.map((p) => p.kind), ["question", "permission", "permission", "permission", "permission"]);
      assert.match(prompts[1].detail, /newName/);
      assert.equal(prompts[2].detail, "git status --short");
      assert.match(requests[1].steps[0].results[1].text, /The developer answers: newName/);
      assert.match(requests[2].steps[1].results[0].text, /Renamed in: .*src\/agent\.ts[^]*still written in[^]*src\/agent\.md/);
      assert.match(requests[3].steps[2].results[0].text, /The developer said no.*use the other/);
      assert.match(last(-1)[1], /Written src\/more\.ts/);
      const [work, proposal] = state().history.slice(-2);
      assert.equal(work.kind, "agent");
      assert.equal(work.text, "Renamed.");
      assert.equal(work.streaming, false);
      assert.deepEqual(work.plan, [{ text: "Rename", status: "doing" }]);
      assert.equal(proposal.kind, "proposal");
      assert.match(proposal.summary, /Tried with `git --version`: it passes/);
      assert.deepEqual(proposal.files.map((f: { path: string }) => f.path).sort(), ["src/agent.ts", "src/agentUse.ts", "src/more.ts"]);
      assert.match(fs.readFileSync(target, "utf8"), /oldName/, "the file is only shown changed, until it is decided");
      assert.equal(fs.existsSync(path.join(folder, ".patogramer", "notes.md")), false);
      await controller.handle({ type: "discardAll" });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    });

    await step("the agent shows its plan first, and nothing is done until it is approved", async () => {
      await config().update("checkCommand", "git --version", vscode.ConfigurationTarget.Workspace);
      await controller.newConversation();
      await controller.setAgentPlan(true);
      try {
        const { requests, prompts } = await runAgentTask("With a plan", [
          { calls: [act("write_file", { path: "src/plan.txt", content: "x\n" })] },
          { calls: [act("propose_plan", { steps: ["Write it", "Delete everything"], notes: "Short" })] },
          { calls: [act("propose_plan", { steps: ["Write it", "Try it"] })] },
          { calls: [act("write_file", { path: "src/plan.txt", content: "x\n" })] },
          { answer: "Done." },
        ], [{ value: "other", text: "delete nothing" }, { value: "ok", text: "1. Write it well\n2. Try it" }, { value: "once" }, { value: "always" }]);
        assert.deepEqual(prompts.map((p) => p.kind), ["plan", "plan", "permission", "permission"]);
        assert.deepEqual(prompts[0].steps, ["Write it", "Delete everything"]);
        assert.match(requests[1].steps[0].results[0].text, /propose_plan first/);
        assert.match(requests[2].steps[1].results[0].text, /delete nothing/);
        assert.match(requests[3].steps[2].results[0].text, /1\. Write it well/);
        assert.deepEqual(state().history.at(-2).plan.map((p: { text: string }) => p.text), ["Write it well", "Try it"]);
        assert.equal(state().history.at(-2).tokens, 50);
        await controller.discardAll();
      } finally {
        await controller.setAgentPlan(false);
      }
    });

    await step("the agent goes on from where it stopped, also after closing VS Code", async () => {
      await controller.newConversation();
      await config().update("agentMaxRounds", 1, vscode.ConfigurationTarget.Global);
      try {
        await runAgentTask("In two parts", [{ calls: [act("write_file", { path: "src/part1.txt", content: "1\n" })] }, { answer: "Not yet." }], [{ value: "once" }]);
        assert.equal(state().resume, true);
        await controller.proposals.drop(); // as after closing: the changes to decide are not there
        assert.equal(state().proposal, undefined);
        const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        const requests: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
        const script: Reply[] = [{ calls: [act("read_file", { path: "src/part1.txt" })] }, { answer: "All done." }];
        await config().update("agentMaxRounds", undefined, vscode.ConfigurationTarget.Global);
        client.agentStream = async (request: unknown) => (requests.push(structuredClone(request)), { answer: "", tokens: 1, ...script.shift() });
        try {
          await controller.handle({ type: "resume" });
        } finally {
          delete client.agentStream;
        }
        assert.match(requests[0].question, /^In two parts[^]*stopped half way/);
        assert.equal(requests[0].steps.length, 1);
        assert.match(requests[1].steps[1].results[0].text, /1/);
        assert.deepEqual(state().proposal.changes.map((c: { path: string }) => c.path), ["src/part1.txt"]);
        assert.equal(state().resume, false);
        await controller.discardAll();
      } finally {
        await config().update("agentMaxRounds", undefined, vscode.ConfigurationTarget.Global);
      }
    });

    await step("the agent goes on while the check fails, and without asking the result is written", async () => {
      await controller.newConversation();
      fs.writeFileSync(path.join(folder, "src", "value.txt"), "bad\n");
      const command = process.platform === "win32" ? "findstr good src\\value.txt" : "grep good src/value.txt";
      await config().update("checkCommand", command, vscode.ConfigurationTarget.Workspace);
      const valueNow = async () => (await vscode.workspace.openTextDocument(path.join(folder, "src", "value.txt"))).getText();
      const warning = vscode.window.showWarningMessage;
      let warned = 0;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (vscode.window as any).showWarningMessage = async (_text: string, _options: object, yes: string) => (warned++, yes);
      try {
        await controller.setAgentPermissions("auto");
        await controller.setAgentPermissions("auto");
        assert.equal(warned, 1, "it is explained the first time");
        const { requests } = await runAgentTask("Make it good", [
          { calls: [act("write_file", { path: "src/value.txt", content: "still bad\n" }), act("run_command", { command: "git push" }), act("remember", { note: "Values are good" })] },
          { answer: "Done." },
          { calls: [act("write_file", { path: "src/value.txt", content: "good\n" })] },
          { answer: "Now it is good." },
        ]);
        assert.match(requests[1].steps[0].results[1].text, /Refused/);
        assert.match(requests[2].steps[1].results[0].text, /It failed/);
        assert.equal(requests[2].steps[1].calls[0].name, "run_check");
        assert.ok(!requests[0].tools.includes("ask_developer"));
        assert.match(state().history.at(-1).summary, /it passes/);
        assert.equal((await valueNow()).trim(), "good");
        const { requests: later } = await runAgentTask("And now?", [{ answer: "Nothing." }]);
        assert.match(later[0].guide, /Values are good/);

        // Cancelled half way: what it did is there to decide, never written.
        const running = runAgentTask("Again", [
          { calls: [act("write_file", { path: "src/value.txt", content: "half\n" })] },
          () => (controller.cancel(), {}),
        ]);
        await running;
        assert.equal(state().proposal.changes[0].status, "pending");
        await controller.handle({ type: "discardAll" });
        assert.equal((await valueNow()).trim(), "good");
      } finally {
        vscode.window.showWarningMessage = warning;
        await controller.setAgentPermissions("ask");
        await config().update("checkCommand", undefined, vscode.ConfigurationTarget.Workspace);
        fs.rmSync(path.join(folder, ".patogramer", "notes.md"), { force: true });
        await controller.newConversation();
      }
    });

    await step("the agent reviews its own changes, and goes back to a step", async () => {
      await controller.newConversation();
      await config().update("agentReview", true, vscode.ConfigurationTarget.Global);
      await config().update("checkCommand", "git --version", vscode.ConfigurationTarget.Workspace);
      const reviewer = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      const asked: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      reviewer.review = async (request: unknown) => (asked.push(request), { summary: "", findings: [{ path: "src/one.txt", line: 1, severity: "warning", message: "One is little" }], tokens: 5 });
      try {
        const { requests } = await runAgentTask("Two files", [
          { calls: [act("write_file", { path: "src/one.txt", content: "1\n" })] },
          { calls: [act("write_file", { path: "src/two.txt", content: "2\n" })] },
          { answer: "Written." },
          { answer: "The finding is fine as it is." },
        ], [{ value: "always" }, { value: "always" }]);
        assert.match(JSON.stringify(requests[3].steps.at(-1)), /One is little/);
        assert.equal(asked.length, 1, "it is reviewed once");
        assert.match(asked[0].diff, /two\.txt/);
        assert.match(state().history.at(-1).summary, /reviewed its own changes/);
      } finally {
        delete reviewer.review;
        await config().update("agentReview", false, vscode.ConfigurationTarget.Global);
      }
      const work = state().history.at(-2);
      assert.equal(work.points.length, 3, "before, and each file");
      await controller.applyAll();
      const one = path.join(folder, "src", "one.txt");
      const two = path.join(folder, "src", "two.txt");
      assert.ok(fs.existsSync(one) && fs.existsSync(two));

      const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      const requests: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      client.agentStream = async (request: unknown) => (requests.push(structuredClone(request)), { answer: "Only one.", tokens: 1 });
      const warning = vscode.window.showWarningMessage;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (vscode.window as any).showWarningMessage = async (_text: string, _options: object, undo: string) => undo;
      try {
        await controller.handle({ type: "goBack", id: work.id, index: 1, text: "leave it with one" });
      } finally {
        vscode.window.showWarningMessage = warning;
        delete client.agentStream;
      }
      assert.match(requests[0].question, /gone back[^]*leave it with one/);
      assert.equal(requests[0].steps.length, 1);
      assert.ok(!fs.existsSync(two), "what came after is undone");
      assert.deepEqual(state().proposal.changes.map((c: { path: string }) => c.path), ["src/one.txt"]);
      await controller.handle({ type: "discardAll" });
    });

    await step("the agent hears the developer while it works, shares the work and proves its fix", async () => {
      await controller.newConversation();
      await controller.setAgentPermissions("ask");
      const features = controller.connection.info!.features!;
      const added = ["model_choice", "agent_summary"].filter((name) => !features.includes(name));
      features.push(...added);
      fs.writeFileSync(path.join(folder, "src", "sum.js"), "exports.sum = (a, b) => a - b;\n");
      const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      await config().update("agentHelpers", true, vscode.ConfigurationTarget.Global);
      const models: string[] = [];
      let heard: unknown;
      const helper = (request: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        models.push(`${request.question}: ${request.model}`);
        return request.steps.length ? { answer: "Written." } : { calls: [act("write_file", { path: `src/${request.question}.txt`, content: "x\n" })] };
      };
      try {
        const { requests, last } = await runAgentTask("Fix the sum", [
          { calls: [act("write_file", { path: "src/sum.js", content: "exports.sum = (a, b) => a + b;\n" }), act("write_file", { path: "src/sum.test.js", content: "if (require('./sum').sum(2, 1) !== 3) process.exit(1);\n" })] },
          () => {
            assert.equal(state().listens, true);
            void controller.handle({ type: "tell", text: "Do not touch value.txt" });
            heard = structuredClone(state().history.at(-1).said);
            return { calls: [act("share_work", { parts: [{ title: "One", task: "one", simple: true }, { title: "Two", task: "two" }] })] };
          },
          { calls: [act("prove_fix", { tests: ["src/sum.test.js"], command: "node src/sum.test.js" })] },
          { answer: "Fixed." },
        ], [{ value: "always" }, { value: "always" }], helper);
        assert.deepEqual(heard, [{ text: "Do not touch value.txt", read: false }]);
        assert.deepEqual(state().history.at(-2).said, [{ text: "Do not touch value.txt", read: true }]);
        assert.equal(requests[2].steps.at(-1).calls[0].name, "developer_says");
        assert.match(requests[2].steps.at(-1).results[0].text, /Do not touch value\.txt/);
        assert.match(requests[2].steps.at(-2).results[0].text, /## One[^]*Changed: src\/one\.txt[^]*## Two[^]*Changed: src\/two\.txt/);
        assert.match(last(-1)[0], /fails without your fix and passes with it/);
        assert.deepEqual([...new Set(models)].sort(), ["one: fast", "two: strong"]);
        const { summary, files } = state().history.at(-1);
        assert.match(summary, /Proven with a test: `node src\/sum\.test\.js`/);
        assert.deepEqual(files.map((f: { path: string }) => f.path).sort(), ["src/one.txt", "src/sum.js", "src/sum.test.js", "src/two.txt"]);
        assert.equal(state().listens, false);
        await controller.handle({ type: "discardAll" });

        // A task that does not fit: its first steps are summed up.
        const limit = controller.connection.info!.tool_chars;
        controller.connection.info!.tool_chars = 6000;
        const summed: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
        client.summarize = async (request: unknown) => (summed.push(structuredClone(request)), { text: "It listed the files.", tokens: 7 });
        try {
          const { requests: long } = await runAgentTask("A long one", [
            ...Array.from({ length: 5 }, (_, i) => ({ answer: `${i}`.repeat(1800), calls: [act("list_files", {})] })), { answer: "Done." },
          ]);
          assert.ok(summed.length && summed[0].steps.length > 1);
          assert.equal(long.at(-1).steps[0].results[0].text, "It listed the files.");
        } finally {
          controller.connection.info!.tool_chars = limit;
          delete client.summarize;
        }
      } finally {
        added.forEach((name) => features.splice(features.indexOf(name), 1));
        await controller.handle({ type: "discardAll" });
        fs.rmSync(path.join(folder, "src", "sum.js"));
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    await step("the agent delivers documents and pictures, that are opened, kept and undone whole", async () => {
      await controller.newConversation();
      await controller.setAgentPermissions("ask");
      const program = "const fs = require('fs'); fs.writeFileSync('report.docx', Buffer.from([80, 75, 0, 13, 10, 255])); fs.writeFileSync('dot.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));";
      const { last } = await runAgentTask("Write a report", [
        { calls: [act("write_file", { path: "bad.docx", content: "text" }), act("write_file", { path: "make.js", content: program }), act("run_command", { command: "node make.js", reason: "To make it" })] },
        { calls: [act("delete_file", { path: "make.js" })] },
        { answer: "Made." },
      ], [{ value: "always" }, { value: "once" }]);
      assert.match(last(0)[0], /not a text file/);
      const changes = () => state().proposal.changes as Array<{ id: string; path: string; size: number; status: string; blocks: unknown }>;
      assert.deepEqual(changes().map((c) => [c.path, c.size > 0, c.status, c.blocks]), [["dot.png", true, "pending", null], ["report.docx", true, "pending", null]]);
      const report = path.join(folder, "report.docx");
      assert.equal(fs.existsSync(report), false);
      await controller.handle({ type: "showInFile", id: changes()[0].id });
      await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((tab) => tab.label === "dot.png")), "the picture is open");
      await controller.handle({ type: "applyAll" });
      assert.deepEqual(changes().map((c) => c.status), ["applied", "applied"]);
      assert.deepEqual([...fs.readFileSync(report)], [80, 75, 0, 13, 10, 255]);
      await controller.proposals.undoRound(state().history.at(-1).id, false);
      assert.equal(fs.existsSync(report), false);
      assert.equal(fs.existsSync(path.join(folder, "dot.png")), false);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    });

    await step("Git helps: the conflicts of a file are resolved, and some lines say why they are so", async () => {
      await controller.newConversation();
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
      await controller.newConversation();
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
      await controller.setAgentPlan(false);
    });

    await step("a file in the old encoding of Windows is changed and saved in it", async () => {
      await controller.newConversation();
      const old = path.join(folder, "src", "old.txt");
      fs.writeFileSync(old, Buffer.from("Informaci\xf3n\nprecio 1\n", "latin1"));
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(old)); // as UTF-8: with a strange character
      const { requests } = await runAgentTask("Change the price", [
        { calls: [act("read_file", { path: "src/old.txt" })] },
        { calls: [act("edit_file", { path: "src/old.txt", old_text: "precio 1", new_text: "precio 2 €, año" })] },
        { answer: "Done." },
      ], [{ value: "always" }]);
      assert.match(requests[1].steps[0].results[0].text, /Información/);
      await controller.applyAll();
      const document = await vscode.workspace.openTextDocument(old);
      assert.equal(document.getText().replace(/\r\n/g, "\n"), "Información\nprecio 2 €, año\n");
      await document.save();
      assert.deepEqual(fs.readFileSync(old), Buffer.from("Informaci\xf3n\nprecio 2 \x80, a\xf1o\n", "latin1"));
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      fs.rmSync(old);
      await controller.newConversation();
    });

    await step("the tasks have their tab, wait in a queue and take over from a chat", async () => {
      await controller.handle({ type: "tab", tab: "chat" });
      await controller.newConversation();
      assert.deepEqual([state().tab, state().listing], ["chat", false]);
      await controller.setMode("ask");
      await controller.run("How does Calc work?");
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
        const second = controller.run("The second one");
        await waitFor(() => state().agentTasks.some((task: { state: string }) => task.state === "waiting"), "the queue");
        await second;
        assert.equal(state().listing, true, "back to the list, to write another");
        await controller.run("The third one");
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
      await controller.newConversation();
      await controller.setMode("ask");
      await controller.run("First");
      await controller.run("Second");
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

    await step("a quick button does its thing and leaves the mode ready to refine", async () => {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(calc));
      await controller.newConversation();
      await controller.handle({ type: "quick", mode: "document", text: "" });
      assert.deepEqual([state().history[0].mode, state().mode], ["document", "edit"]);
      await controller.handle({ type: "discardAll" });
    });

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
      const type = () => editor.edit((edit) => edit.replace(new vscode.Range(0, 2, 0, 7), "cost"));
      try {
        await type();
        await new Promise((resolve) => setTimeout(resolve, 1200));
        assert.equal(nextEdits.current, undefined, "nothing while it is off");
        await vscode.commands.executeCommand("undo");
        await controller.handle({ type: "setting", name: "completions", value: true });
        editor.selection = new vscode.Selection(0, 2, 0, 2);
        await type();
        await waitFor(() => nextEdits.current !== undefined, "the next edit");
        assert.deepEqual([nextEdits.current!.line, nextEdits.current!.new], [2, ["g(cost);"]]);
        await vscode.commands.executeCommand("devfactory.nextEdit");
        assert.equal(editor.selection.active.line, 2);
        await vscode.commands.executeCommand("devfactory.nextEdit");
        assert.equal(editor.document.getText().replace(/\r/g, ""), "f(cost);\nconst other = 1;\ng(cost);\n");
        assert.equal(state().typing.week.nextAccepted, 1);

        await controller.handle({ type: "pauseSuggestions", value: true });
        assert.ok(state().typing.pausedUntil);
        assert.equal(controller.typing.clientFor(editor.document, "complete"), undefined);
        await controller.handle({ type: "pauseSuggestions", value: false });
        assert.ok(controller.typing.clientFor(editor.document, "complete"));
        await controller.handle({ type: "suggestIn", language: "typescript", value: false });
        assert.deepEqual(state().typing.off, ["typescript"]);
        assert.equal(controller.typing.clientFor(editor.document, "complete"), undefined);
        await controller.handle({ type: "suggestIn", language: "typescript", value: true });
        await vscode.commands.executeCommand("devfactory.suggestions");
        assert.equal(state().page.id, "suggestions");
        await controller.handle({ type: "page", page: "" });
      } finally {
        await config().update("completions", undefined, vscode.ConfigurationTarget.Global);
        await config().update("completionsOffFor", undefined, vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        fs.rmSync(file);
      }
    });

    await step("the delicate files go first, and what is always corrected becomes a note", async () => {
      const client = await controller.ensureConnected() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
      const names = ["a.txt", "Login.cs", "Shop.cs"];
      const proposal = (n: number) => ({ summary: "Done.", tokens: 0, changes: names.map((name) => ({ path: `fix${n}/${name}`, action: "create", content: name.endsWith(".cs") ? "var total = 1;\n" : "text\n", explanation: "" })) });
      try {
        await controller.setMode("edit");
        for (const n of [1, 2]) {
          client.propose = async () => proposal(n);
          await controller.newConversation();
          await controller.run("Make them");
          assert.deepEqual(state().proposal.changes.map((c: { path: string }) => path.posix.basename(c.path)), ["Login.cs", "Shop.cs", "a.txt"]);
          assert.equal(state().proposal.changes[0].risk.reason, "security");
          await controller.handle({ type: "applyAll" });
          for (const name of ["Login.cs", "Shop.cs"]) {
            const document = await vscode.workspace.openTextDocument(path.join(folder, `fix${n}`, name));
            const edit = new vscode.WorkspaceEdit();
            edit.replace(document.uri, new vscode.Range(0, 0, 0, 3), "int");
            await vscode.workspace.applyEdit(edit);
            await document.save();
          }
        }
        assert.deepEqual(state().lesson, { from: "var", to: "int", times: 4 });
        await controller.handle({ type: "lesson", value: true });
        assert.equal(state().lesson, undefined);
        assert.match(fs.readFileSync(path.join(folder, ".patogramer", "notes.md"), "utf8"), /`int`.*`var`/);
      } finally {
        delete client.propose;
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        fs.rmSync(path.join(folder, ".patogramer", "notes.md"), { force: true });
        [1, 2].forEach((n) => fs.rmSync(path.join(folder, `fix${n}`), { recursive: true, force: true }));
        await controller.newConversation();
      }
    });

    await step("the helpers and the tools of an MCP server work for the agent", async () => {
      const script = path.join(folder, "..", "mcp.js");
      fs.writeFileSync(script, `require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const m = JSON.parse(line);
        const result = m.method === "tools/list" ? { tools: [{ name: "hello", inputSchema: { type: "object" } }] } : m.method === "tools/call" ? { content: [{ type: "text", text: "hello from outside" }] } : { protocolVersion: "2025-06-18" };
        if (m.id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      });`);
      await config().update("mcpServers", { out: { command: "node", args: [script] }, broken: { command: "node", args: ["-e", "process.exit(1)"] } }, vscode.ConfigurationTarget.Global);
      try {
        const { requests, prompts } = await runAgentTask("Ask around", [
          { calls: [act("out__hello"), act("ask_helpers", { questions: ["What is Calc?", "What is Looked?"] })] },
          { answer: "Asked." },
        ], [{ value: "once" }]);
        assert.deepEqual(requests[0].external.map((e: { name: string }) => e.name), ["out__hello"]);
        assert.match(prompts[0].title, /hello/);
        assert.match(prompts[0].warning, /another program/);
        const [outside, helpers] = requests[1].steps[0].results;
        assert.equal(outside.text, "hello from outside");
        assert.match(helpers.text, /## What is Calc\?[^]*## What is Looked\?/);
        assert.ok(state().history.at(-1).looked.some((l: string) => /broken could not be started/.test(l)));
      } finally {
        await config().update("mcpServers", undefined, vscode.ConfigurationTarget.Global);
      }
    });

    await step("the model looks at the project by itself, and changes a file it read", async () => {
      const original = "class Looked {}\n";
      fs.writeFileSync(path.join(folder, "src", "Looked.cs"), original);
      fs.writeFileSync(path.join(folder, ".env"), "KEY=Looked\n");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await controller.setMode("ask");
      await controller.run("Is Looked used?");
      assert.deepEqual(state().history.at(-1).looked, ["Searched for “Looked”"]);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const client = await controller.ensureConnected() as any;
      const propose = client.propose;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const requests: any[] = [];
      const call = (id: string, name: string, args: object) => ({ id, name, arguments: args });
      const change = { path: "src/Looked.cs", action: "modify", content: "class Seen {}\n", diff: "" };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      client.propose = async (request: any) => {
        requests.push(structuredClone(request));
        return request.steps?.length
          ? { summary: "Renamed", changes: [change], tokens: 5 }
          : { summary: "", changes: [], tokens: 5, calls: [
            call("1", "read_file", { path: "src/Looked.cs" }), call("2", "read_file", { path: ".env" }),
            call("3", "find_definition", { name: "Looked" }), call("4", "list_problems", {}), call("5", "find_references", { path: "src/Looked.cs", line: 1, name: "Looked" }),
          ] };
      };
      try {
        await controller.setMode("edit");
        await controller.run("Rename the class");
        const [first, second] = requests;
        assert.ok(first.tools.includes("find_references") && first.steps.length === 0);
        const results = second.steps[0].results.map((r: { text: string }) => r.text);
        assert.match(results[0], /=== FILE: src\/Looked\.cs ===\nclass Looked/);
        assert.match(results[1], /may hold secrets/);
        assert.match(results[3], /problems|error|warning/i);
        assert.doesNotMatch(JSON.stringify(second), /KEY=/);
        assert.deepEqual(second.opened, [{ path: "src/Looked.cs", content: original }]);
        const entry = state().history.at(-1);
        assert.equal(entry.kind, "proposal");
        assert.deepEqual(entry.files.map((f: { path: string; action: string }) => [f.path, f.action]), [["src/Looked.cs", "modify"]]);
        assert.equal(entry.looked.length, 5);
        await controller.handle({ type: "discardAll" });

        // A file it never read is not replaced.
        client.propose = async () => ({ summary: "New", changes: [{ ...change, action: "create" }], tokens: 5 });
        await controller.handle({ type: "includeActive", value: false });
        await controller.newConversation();
        await controller.run("Write a class");
        assert.match(state().history.at(-1).text, /without having read it whole/);
        assert.equal(fs.readFileSync(path.join(folder, "src", "Looked.cs"), "utf8").replace(/\r/g, ""), original);
      } finally {
        client.propose = propose;
        await controller.handle({ type: "includeActive", value: true });
        fs.rmSync(path.join(folder, ".env"));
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

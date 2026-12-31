// What is asked with a button, a menu or the lightbulb: each one writes the message and brings what it is about.
import * as vscode from "vscode";
import { diagnosticMessage, DiagnosticRequest } from "./codeActions";
import type { Controller } from "./controller";
import { conflictedFiles, conflictsIn, conflictText } from "./core/conflicts";
import { checkFailedText, failedCommandText, findingsText } from "./core/context";
import { Entry } from "./core/history";
import { t } from "./core/i18n";
import { lineHistory } from "./core/lineHistory";
import { mayHoldSecrets, samePath, toFull, toRelative } from "./core/workspace";
import { openAtLine, readCurrent } from "./editorOps";
import { explainText, ModeId, settings } from "./host";

/** Of what is known from Git about a conflict or some lines, the most characters that go with the message. */
const MAX_FROM_GIT = 13_000;

/** Messages that the developer does not have to write. */
export class Shortcuts {
  constructor(private readonly controller: Controller) {}

  /** The buttons of the welcome. */
  async starter(action: string): Promise<void> {
    if (action === "explain") {
      await this.controller.messenger.run(explainText(), undefined, "ask");
    } else if (action === "tests" || action === "review" || action === "document") {
      await this.controller.messenger.run("", undefined, action);
    }
  }

  /** Asks why the last command of the terminal failed, or for a fix. */
  async helpWithFailure(fix: boolean): Promise<void> {
    if (!this.controller.tasks.canStart()) {
      return;
    }
    const failure = this.controller.context.takeFailure();
    if (!failure) {
      void vscode.window.showInformationMessage(t("No command has failed in the terminal lately. VS Code's shell integration has to be on for Patogramer to see it."));
      return;
    }
    const text = fix ? t("Fix what makes {0} fail.", failure.command) : t("Explain why {0} fails and how to fix it.", failure.command);
    await this.controller.messenger.run(text, { extra: failedCommandText(failure), label: t("output of {0}", failure.command) }, fix ? this.fixMode : "ask");
  }

  dismissFailure(): void {
    this.controller.context.takeFailure();
    this.controller.notify();
  }

  /** Somebody who is not looking at the panel is told, only if they asked for it. */
  async commandFailed(): Promise<void> {
    const failure = this.controller.context.pendingFailure();
    if (settings().failureHelp !== "notice" || this.controller.isPanelVisible() || !failure) {
      return;
    }
    const [explain, fix] = [t("Explain it"), t("Fix it")];
    const chosen = await vscode.window.showInformationMessage(t("{0} failed.", failure.command), explain, fix);
    if (chosen) {
      await vscode.commands.executeCommand("patogramer.openPanel");
      await this.helpWithFailure(chosen === fix);
    }
  }

  /** Reviews what is proposed, before it is applied. */
  async reviewProposal(): Promise<void> {
    const live = this.controller.proposals.current;
    const diff = live?.conversation.changes.filter((c) => c.status === "pending").map((c) => c.unifiedDiff()).join("") ?? "";
    if (!live || !diff.trim()) {
      this.controller.tasks.fail(t("There are no pending changes to review."));
      this.controller.notify();
      return;
    }
    if (!this.controller.tasks.canStart()) {
      return;
    }
    this.controller.history.add({ role: "user", mode: "review", text: t("Review the proposal"), files: [] });
    await this.controller.withBusy(t("Reviewing the proposal…"), async (_, task) => {
      await this.controller.assistant.review(await this.controller.ensureConnected(), task, {
        diff, request: "Review this proposed change before it is applied.", root: live.root, source: t("The proposal, before applying it"),
      });
    });
  }

  /** Asks for a fix of a finding of a review, or of all those left. */
  async fixFindings(entryId: string, index?: number): Promise<void> {
    const entry = this.controller.history.find(entryId);
    if (entry?.role !== "assistant" || entry.kind !== "review" || !this.controller.tasks.canStart()) {
      return;
    }
    const asked = entry.asked ?? [];
    const chosen = index === undefined ? entry.findings.map((_, i) => i).filter((i) => !asked.includes(i)) : entry.findings[index] ? [index] : [];
    if (!chosen.length) {
      return;
    }
    const findings = chosen.map((i) => entry.findings[i]);
    this.controller.history.update(entryId, { asked: [...new Set([...asked, ...chosen])] } as Partial<Entry>);
    const [first] = findings;
    await this.controller.messenger.run(findings.length === 1 ? t("Fix this, in {0}: {1}", `${first.path}:${first.line}`, first.message) : t("Fix the {0} findings of the review.", findings.length), {
      extra: findingsText(findings), label: t("the review"), about: { root: entry.root, files: [...new Set(findings.map((f) => f.path))] },
    }, this.fixMode);
  }

  /** Who fixes what a check or a review found: in a task of the agent, the agent. */
  get fixMode(): ModeId {
    return this.controller.history.current.agent ? "agent" : "fix";
  }

  /** Proposes how to join both sides of the conflicts of these files, or of the open one, or of all of them. */
  async resolveConflicts(wanted: string[] = []): Promise<void> {
    if (!this.controller.tasks.canStart()) {
      return;
    }
    await this.controller.guard(async () => {
      const active = this.controller.context.activeFile();
      const root = wanted.length ? this.controller.context.rootFor(wanted[0]) : this.controller.context.anyRoot;
      if (!root) {
        throw new Error(t("Open a folder or a file of the repository first."));
      }
      const read = async (relative: string) => (await readCurrent(vscode.Uri.file(toFull(root, relative)))) ?? "";
      const inConflict = async (names: string[]) => {
        const texts = await Promise.all(names.map(read));
        return names.filter((_, i) => conflictsIn(texts[i]).length);
      };
      const asked = wanted.length ? wanted.map((full) => toRelative(root, full)) : active && samePath(active.root, root) ? [active.relative] : [];
      let files = await inConflict(asked);
      if (!files.length && !wanted.length) {
        files = await inConflict(await conflictedFiles(root));
      }
      if (!files.length) {
        throw new Error(t("There are no conflict marks to resolve. If one side deleted the file and the other changed it, decide in Source Control whether it stays."));
      }
      const label = t("both sides in Git");
      const text = files.length === 1 ? t("Resolve the Git conflicts of {0}.", files[0]) : t("Resolve the Git conflicts of {0} files.", files.length);
      await this.controller.messenger.run(text, { extra: await conflictText(root, files, MAX_FROM_GIT), label, about: { root, files } }, "edit");
    });
  }

  /** Asks why the selected lines, or that of the cursor, are as they are: their history in Git has the answer. */
  async whyIsThis(editor = vscode.window.activeTextEditor, range: vscode.Range | undefined = editor?.selection): Promise<void> {
    if (!this.controller.tasks.canStart()) {
      return;
    }
    await this.controller.guard(async () => {
      if (!editor || !range || editor.document.uri.scheme !== "file") {
        throw new Error(t("Open a file of a Git repository first."));
      }
      const full = editor.document.uri.fsPath;
      const root = this.controller.context.rootFor(full);
      const relative = toRelative(root, full);
      if (mayHoldSecrets(relative)) {
        throw new Error(t("{0} may hold secrets: its history is not sent.", relative));
      }
      const start = range.start.line + 1;
      const end = range.end.character === 0 && range.end.line > range.start.line ? range.end.line : range.end.line + 1;
      const history = await lineHistory(root, relative, editor.document.getText(), start, end, MAX_FROM_GIT);
      if (!history) {
        throw new Error(t("No commit has these lines yet, so Git does not know where they come from."));
      }
      const lines = start === end ? `${start}` : `${start}–${end}`;
      this.select(editor, new vscode.Range(start - 1, 0, end - 1, 0));
      await this.controller.messenger.run(t("Why is this like this? ({0}:{1})", relative, lines), { extra: history, label: t("history of the lines {0}", lines) }, "ask");
    });
  }

  /** Asks for a fix of what makes the check fail, with its output. */
  async fixCheck(entryId: string): Promise<void> {
    const entry = this.controller.history.find(entryId);
    if (entry?.role !== "assistant" || entry.kind !== "check") {
      return;
    }
    await this.controller.messenger.run(t("Fix what makes {0} fail.", entry.command), { extra: checkFailedText(entry), label: t("output of {0}", entry.command) }, this.fixMode);
  }

  /** Sends a message about some lines of a file: the lightbulb and the chat in the editor use it. */
  async runOn(editor: vscode.TextEditor, range: vscode.Range, mode: ModeId, text: string): Promise<void> {
    this.select(editor, range);
    await this.controller.messenger.run(text, undefined, mode);
  }

  /** Selects whole lines, that go with the next message. */
  select(editor: vscode.TextEditor, range: vscode.Range): void {
    const document = editor.document;
    const end = document.lineAt(Math.min(document.lineCount - 1, range.end.line)).range.end;
    editor.selection = new vscode.Selection(new vscode.Position(range.start.line, 0), end);
    this.controller.context.lastEditor = editor;
    this.controller.context.includeActive = true;
  }

  /** The lightbulb: selects the error's lines and asks for a fix (or an explanation). */
  async fixDiagnostic(request: DiagnosticRequest): Promise<void> {
    const document = await vscode.workspace.openTextDocument(request.uri);
    const editor = await vscode.window.showTextDocument(document);
    await this.runOn(editor, request.range, request.explain ? "ask" : "fix", diagnosticMessage(request));
  }

  async openFinding(entryId: string, index: number): Promise<void> {
    const entry = this.controller.history.find(entryId);
    if (entry?.role === "assistant" && entry.kind === "review" && entry.findings[index]) {
      const finding = entry.findings[index];
      await this.controller.guard(() => openAtLine(entry.root, finding.path, finding.line));
    }
  }
}

import * as vscode from "vscode";
import { t } from "./core/i18n";
import { Hunk, LineEdit, PreviewModel, hunkLength } from "./core/previewModel";
import type { PendingChange } from "./core/proposal";
import { LineChange, around, changedWords } from "./core/wordDiff";
import { normalize, samePath, toFull } from "./core/workspace";
import { autoSaves, confirm, defaultEol, onReadingDocuments, openDocument, readCurrent } from "./editorOps";

interface Preview {
  uri: vscode.Uri;
  pending: PendingChange;
  model: PreviewModel;
  /** The file did not exist: rejecting everything removes it again. */
  created: boolean;
  original: string;
}

export interface Settled {
  pending: PendingChange;
  /** What the file has now. */
  content: string;
  /** Whether anything of the proposal was kept. */
  accepted: boolean;
  /** The file before the proposal was shown in it (undefined: it did not exist). */
  original: string | undefined;
}

const KEY = process.platform === "darwin" ? { accept: "⌥Y", reject: "⌥N" } : { accept: "Alt+Y", reject: "Alt+N" };

/** One color per kind of block; the strong one is the bar on the left and the mark in the scroll bar. */
function decoration(kind: "added" | "deleted" | "modified"): vscode.TextEditorDecorationType {
  const strong = new vscode.ThemeColor(`patogramer.${kind}LineMarker`);
  const media = vscode.extensions.getExtension("patogramer-local.patogramer")?.extensionUri;
  return vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor(`patogramer.${kind}LineBackground`),
    borderColor: strong,
    borderStyle: "solid",
    borderWidth: "0 0 0 4px",
    // A +, − or ~ in the gutter, so the kind of change is clear without telling colors apart.
    gutterIconPath: media ? vscode.Uri.joinPath(media, "media", `gutter-${kind}.svg`) : undefined,
    gutterIconSize: "70%",
    overviewRulerColor: strong,
    overviewRulerLane: vscode.OverviewRulerLane.Full,
    textDecoration: kind === "deleted" ? "line-through" : undefined,
    opacity: kind === "deleted" ? "0.75" : undefined,
  });
}

/**
 * Shows proposals inside the files: added lines in green, removed lines in red (still in the file until
 * the removal is accepted) and modified lines in yellow, with Accept / Reject above every block.
 */
/** "+2 lines added", "−1 line removed", "~3 lines changed". */
function describeHunk(hunk: Hunk): string {
  switch (hunk.kind) {
    case "add":
      return t("+{0} line(s) added", hunk.newLines.length);
    case "delete":
      return t("−{0} line(s) removed", hunk.oldLines.length);
    case "modify":
      return t("~{0} line(s) changed", hunk.newLines.length);
  }
}

/** What a screen reader says about a block: the colors and the "was:" text are not read aloud. */
function spoken(hunk: Hunk): string {
  const first = (lines: string[]) => (lines.find((l) => l.trim()) ?? "").trim().slice(0, 80);
  switch (hunk.kind) {
    case "add":
      return t("{0}: {1}", describeHunk(hunk), first(hunk.newLines));
    case "delete":
      return t("{0}: {1}", describeHunk(hunk), first(hunk.oldLines));
    case "modify":
      return t("{0}: now {1}; was {2}", describeHunk(hunk), first(hunk.newLines), first(hunk.oldLines));
  }
}

/**
 * Tells what happened: in the status bar always, and as a notification (which screen readers read aloud)
 * when VS Code is set up for a screen reader.
 */
function announce(text: string): void {
  vscode.window.setStatusBarMessage(`Patogramer: ${text}`, 5000);
  if (vscode.workspace.getConfiguration("editor").get<string>("accessibilitySupport") === "on") {
    void vscode.window.showInformationMessage(`Patogramer: ${text}`);
  }
}

function summary(hunks: readonly Hunk[]): string {
  const count = (kind: Hunk["kind"]) => hunks.filter((h) => h.kind === kind).length;
  return [
    count("add") ? `+${count("add")}` : "",
    count("delete") ? `−${count("delete")}` : "",
    count("modify") ? `~${count("modify")}` : "",
  ].filter(Boolean).join(" ");
}

export class InlinePreviews implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly previews = new Map<string, Preview>();
  private readonly styles = { add: decoration("added"), delete: decoration("deleted"), modify: decoration("modified") };
  /** The words that change inside a modified line, over the yellow of the line. */
  private readonly words = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("patogramer.modifiedTextBackground"),
    borderColor: new vscode.ThemeColor("patogramer.modifiedLineMarker"),
    borderStyle: "solid",
    borderWidth: "0 0 2px 0",
  });
  /** "was: ..." after a modified line. */
  private readonly was = vscode.window.createTextEditorDecorationType({});
  private readonly changes = new WeakMap<Hunk, LineChange[]>();
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.lensesChanged.event;
  private readonly disposables: vscode.Disposable[] = [];
  private selfEdits = 0;
  /** Files VS Code is saving because the developer asked, and those already being asked about. */
  private readonly savedByHand = new Set<string>();
  private readonly asking = new Set<string>();

  constructor(
    private readonly onSettled: (settled: Settled) => void,
    private readonly onChanged: () => void,
    private readonly saveAfter: () => boolean,
    /** Files of the round and how many are decided. */
    private readonly progress: () => { decided: number; total: number },
  ) {
    onReadingDocuments((document) => this.withoutUndecided(document));
    this.disposables.push(
      this.lensesChanged,
      ...Object.values(this.styles),
      this.words,
      this.was,
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, this),
      vscode.workspace.onDidChangeTextDocument((event) => this.documentChanged(event)),
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (event.reason === vscode.TextDocumentSaveReason.Manual && this.previews.has(event.document.uri.toString())) {
          this.savedByHand.add(event.document.uri.toString());
        }
      }),
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (this.savedByHand.delete(document.uri.toString())) {
          void this.savedUndecided(document.uri.toString());
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => this.documentClosed(document)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorateAll()),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateContextKey()),
      vscode.commands.registerCommand("patogramer.acceptBlockAtCursor", () => this.decideAtCursor(true)),
      vscode.commands.registerCommand("patogramer.rejectBlockAtCursor", () => this.decideAtCursor(false)),
      vscode.commands.registerCommand("patogramer.nextBlock", () => this.move(1)),
      vscode.commands.registerCommand("patogramer.previousBlock", () => this.move(-1)),
      vscode.commands.registerCommand("patogramer.acceptBlock", (key: string, id: string) => this.andNext(key, () => this.decide(key, id, true))),
      vscode.commands.registerCommand("patogramer.rejectBlock", (key: string, id: string) => this.andNext(key, () => this.decide(key, id, false))),
      vscode.commands.registerCommand("patogramer.acceptFile", (key?: unknown) => this.andNext(this.keyOf(key), () => this.decideAll(this.keyOf(key), true))),
      vscode.commands.registerCommand("patogramer.rejectFile", (key?: unknown) => this.andNext(this.keyOf(key), () => this.decideAll(this.keyOf(key), false))),
      vscode.commands.registerCommand("patogramer.nextFile", (key?: unknown) => this.nextFile(this.keyOf(key))),
      vscode.commands.registerCommand("patogramer.saveReviewed", () => this.saveReviewed(this.keyOf(undefined))),
    );
  }

  /** The file of a command: its key, the URI of an editor title button, or else the active editor. */
  private keyOf(arg: unknown): string {
    if (typeof arg === "string") {
      return arg;
    }
    if (arg instanceof vscode.Uri) {
      return arg.toString();
    }
    return vscode.window.activeTextEditor?.document.uri.toString() ?? "";
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  /** What a file would have if nothing else were kept. */
  private withoutUndecided(document: vscode.TextDocument): string {
    const text = document.getText();
    const preview = this.previews.get(document.uri.toString());
    return preview ? preview.model.withoutUndecided(text.split(/\r?\n/)).join(document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n") : text;
  }

  /** Whether a file shows changes to be decided. */
  shows(uri: vscode.Uri): boolean {
    return this.previews.has(uri.toString());
  }

  /** Blocks left to review for a change, or undefined if it is not shown in its file. */
  blocksLeft(pending: PendingChange): number | undefined {
    for (const preview of this.previews.values()) {
      if (preview.pending === pending) {
        return preview.model.hunks.length;
      }
    }
    return undefined;
  }

  /**
   * Writes the proposal into the file, marked block by block, sensitive files too: nothing reaches the disk
   * until the developer saves. The exception is a sensitive file with auto save on, which would be written
   * before deciding: `ask` confirms it first, and without it the file is not shown. Returns false if it was
   * not shown (pending.note says why).
   */
  async show(root: string, pending: PendingChange, options: { ask: boolean; focus: boolean; reveal: boolean }): Promise<boolean> {
    if (pending.action === "delete" || pending.after === undefined) {
      return false;
    }
    const target = vscode.Uri.file(toFull(root, pending.path));
    const existing = [...this.previews.values()].find((p) => samePath(p.uri.fsPath, target.fsPath));
    if (existing && existing.pending === pending) {
      await this.reveal(existing, true);
      return true;
    }
    if (existing) {
      await this.withdraw(existing);
    }
    if (pending.sensitive && autoSaves(target)) {
      const agreed = options.ask && (await confirm(
        t("Auto save is on: {0} would be written to disk before you decide.", pending.path),
        t("Show in file"),
        t("It is a sensitive file (CI, settings, dependencies or secrets). The diff shows the same change without touching the file."),
      ));
      if (!agreed) {
        pending.note = t("Sensitive file and auto save is on: check it in the diff, so it is not written before you decide.");
        return false;
      }
    }
    pending.note = undefined;
    const created = (await readCurrent(target)) === undefined;
    if (created) {
      const make = new vscode.WorkspaceEdit();
      make.createFile(target, { ignoreIfExists: true });
      await this.edit(make);
    }
    const document = await openDocument(target);
    const uri = document.uri; // as VS Code knows it: the proposal may write the path in another case
    const original = document.getText();
    const model = new PreviewModel(original, pending.after);
    const preview: Preview = { uri, pending, model, created, original };
    if (model.done) {
      this.onSettled({ pending, content: original, accepted: true, original: created ? undefined : original });
      return true;
    }
    const eol = created ? defaultEol() : document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
    const trailing = normalize(pending.after).endsWith("\n") ? eol : "";
    const whole = new vscode.WorkspaceEdit();
    whole.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(original.length)), model.previewLines.join(eol) + trailing);
    if (!(await this.edit(whole))) {
      throw new Error(t("VS Code could not apply the change to {0}.", pending.path));
    }
    this.previews.set(uri.toString(), preview);
    this.refresh();
    if (options.reveal) {
      await this.reveal(preview, options.focus);
    }
    return true;
  }

  /** Keeps (accept) or drops (reject) every block left in the file of this change. */
  async decideChange(pending: PendingChange, accept: boolean): Promise<void> {
    for (const [key, preview] of this.previews) {
      if (preview.pending === pending) {
        await this.decideAll(key, accept);
      }
    }
  }

  /** Puts every previewed file back as it was, without settling the changes (a new round replaces them). */
  async withdrawAll(): Promise<void> {
    for (const preview of [...this.previews.values()]) {
      await this.withdraw(preview);
    }
  }

  async decide(key: string, id: string, accept: boolean): Promise<void> {
    const preview = this.previews.get(key);
    if (!preview) {
      return;
    }
    const hunk = preview.model.hunks.find((h) => h.id === id);
    const edit = accept ? preview.model.accept(id) : preview.model.reject(id);
    await this.applyLineEdit(preview, edit);
    await this.afterDecision(preview);
    if (hunk) {
      const left = preview.model.hunks.length;
      announce(`${accept ? t("Kept") : t("Discarded")}: ${describeHunk(hunk)}. ${left ? t("{0} change(s) left in this file.", left) : t("No changes left in this file.")}`);
    }
  }

  async decideAll(key: string, accept: boolean): Promise<void> {
    const preview = this.previews.get(key);
    if (!preview) {
      return;
    }
    // From the bottom up, so the blocks above keep their lines.
    for (const hunk of [...preview.model.hunks].sort((a, b) => b.start - a.start)) {
      await this.applyLineEdit(preview, accept ? preview.model.accept(hunk.id) : preview.model.reject(hunk.id));
    }
    await this.afterDecision(preview);
    announce(accept ? t("Kept every change in the file.") : t("Discarded every change in the file."));
  }

  /** Decides, and if that was the last change of the file, goes on to the next file with changes. */
  private async andNext(key: string, decide: () => Promise<void>): Promise<void> {
    const had = this.previews.has(key);
    await decide();
    if (had && !this.previews.has(key)) {
      await this.nextFile(key);
    }
  }

  /** Opens the next file with changes to decide, after the given one. */
  private async nextFile(key: string): Promise<void> {
    const keys = [...this.previews.keys()];
    const next = this.previews.get(keys[(keys.indexOf(key) + 1) % keys.length]);
    if (next && next.uri.toString() !== key) {
      await this.reveal(next, true);
      announce(t("Next file: {0}", next.pending.path));
    }
  }

  /** Ctrl+S in a file with undecided changes: decides first, so a mix of old and new lines is not saved. */
  private async saveReviewed(key: string): Promise<void> {
    const preview = this.previews.get(key);
    if (!preview) {
      await vscode.commands.executeCommand("workbench.action.files.save");
      return;
    }
    const keepAll = t("Keep all and save");
    const discardAll = t("Discard all and save");
    const choice = await vscode.window.showWarningMessage(
      t("{0} still has {1} change(s) to decide.", preview.pending.path, preview.model.hunks.length),
      { modal: true, detail: t("Saving now would write a mix of the old and the new lines. Cancel goes back to the review without saving.") },
      keepAll,
      discardAll,
    );
    if (choice) {
      await this.decideAndSave(key, preview, choice === keepAll);
    }
  }

  /** It was saved some other way (the File menu, Save All): says so and offers to put it right. */
  private async savedUndecided(key: string): Promise<void> {
    const preview = this.previews.get(key);
    if (!preview || this.asking.has(key)) {
      return;
    }
    this.asking.add(key);
    try {
      const keepAll = t("Keep all and save");
      const discardAll = t("Discard all and save");
      const choice = await vscode.window.showWarningMessage(
        t("{0} was saved with {1} change(s) to decide: on disk it mixes the old and the new lines.", preview.pending.path, preview.model.hunks.length),
        keepAll,
        discardAll,
        t("Keep reviewing"),
      );
      if (choice === keepAll || choice === discardAll) {
        await this.decideAndSave(key, preview, choice === keepAll);
      }
    } finally {
      this.asking.delete(key);
    }
  }

  private async decideAndSave(key: string, preview: Preview, accept: boolean): Promise<void> {
    if (this.previews.get(key) !== preview) {
      return; // decided meanwhile
    }
    await this.andNext(key, async () => {
      await this.decideAll(key, accept);
      const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
      if (document?.isDirty && (accept || !preview.created)) {
        await document.save();
      }
    });
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const key = document.uri.toString();
    const preview = this.previews.get(key);
    if (!preview) {
      return [];
    }
    const top = new vscode.Range(0, 0, 0, 0);
    const left = preview.model.hunks.length;
    const lenses = [
      new vscode.CodeLens(top, { title: `${t("Patogramer: {0} change(s) to review", left)} (${summary(preview.model.hunks)})`, command: "" }),
      new vscode.CodeLens(top, { title: `$(check-all) ${t("Keep all")}`, command: "patogramer.acceptFile", arguments: [key], tooltip: t("Keep every proposed change in this file") }),
      new vscode.CodeLens(top, { title: `$(discard) ${t("Discard all")}`, command: "patogramer.rejectFile", arguments: [key], tooltip: t("Leave this file as it was") }),
    ];
    const { decided, total } = this.progress();
    if (this.previews.size > 1) {
      lenses.push(new vscode.CodeLens(top, { title: `$(arrow-right) ${t("Next file")} (${t("{0} of {1} files decided", decided, total)})`, command: "patogramer.nextFile", arguments: [key], tooltip: t("Go to the next file with changes to decide") }));
    }
    if (preview.pending.sensitive) {
      lenses.push(new vscode.CodeLens(top, { title: `$(warning) ${t("Sensitive file (CI, settings, dependencies or secrets): check it before keeping it")}`, command: "" }));
    }
    for (const hunk of preview.model.hunks) {
      const at = new vscode.Range(hunk.start, 0, hunk.start, 0);
      const what = describeHunk(hunk);
      lenses.push(
        new vscode.CodeLens(at, { title: what, command: "" }),
        new vscode.CodeLens(at, { title: `$(check) ${t("Keep")} (${KEY.accept})`, command: "patogramer.acceptBlock", arguments: [key, hunk.id], tooltip: t("Keep this change") }),
        new vscode.CodeLens(at, { title: `$(discard) ${t("Discard")} (${KEY.reject})`, command: "patogramer.rejectBlock", arguments: [key, hunk.id], tooltip: t("Leave these lines as they were") }),
      );
    }
    return lenses;
  }

  // --- Internals ---------------------------------------------------------------------------------
  private async edit(edit: vscode.WorkspaceEdit): Promise<boolean> {
    this.selfEdits++;
    try {
      return await vscode.workspace.applyEdit(edit);
    } finally {
      this.selfEdits--;
    }
  }

  private async applyLineEdit(preview: Preview, change: LineEdit | undefined): Promise<void> {
    if (!change) {
      return;
    }
    const document = await openDocument(preview.uri);
    const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
    const edit = new vscode.WorkspaceEdit();
    if (change.end < document.lineCount) {
      edit.replace(preview.uri, new vscode.Range(change.start, 0, change.end, 0), change.lines.map((line) => line + eol).join(""));
    } else {
      // The block reaches the last line, which has no line break after it.
      const end = document.lineAt(document.lineCount - 1).range.end;
      if (change.lines.length) {
        edit.replace(preview.uri, new vscode.Range(new vscode.Position(change.start, 0), end), change.lines.join(eol));
      } else {
        const start = change.start > 0 ? document.lineAt(change.start - 1).range.end : new vscode.Position(0, 0);
        edit.replace(preview.uri, new vscode.Range(start, end), "");
      }
    }
    await this.edit(edit);
  }

  private async afterDecision(preview: Preview): Promise<void> {
    if (preview.model.done) {
      await this.finish(preview);
    } else {
      this.refresh();
    }
  }

  private async finish(preview: Preview): Promise<void> {
    this.previews.delete(preview.uri.toString());
    this.refresh();
    const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === preview.uri.toString());
    const content = document?.getText() ?? preview.original;
    const accepted = normalize(content) !== normalize(preview.original);
    if (preview.created && !accepted) {
      const remove = new vscode.WorkspaceEdit();
      remove.deleteFile(preview.uri, { ignoreIfNotExists: true });
      await this.edit(remove);
      this.onSettled({ pending: preview.pending, content: "", accepted: false, original: undefined });
      return;
    }
    if (document && accepted && this.saveAfter()) {
      await document.save();
    }
    this.onSettled({ pending: preview.pending, content, accepted, original: preview.created ? undefined : preview.original });
  }

  /** The block under the cursor, or else the next one below it, or else the first. */
  private blockAtCursor(): { key: string; preview: Preview; hunk: Hunk } | undefined {
    const editor = vscode.window.activeTextEditor;
    const key = editor?.document.uri.toString();
    const preview = key ? this.previews.get(key) : undefined;
    if (!editor || !key || !preview || preview.model.done) {
      return undefined;
    }
    const line = editor.selection.active.line;
    const hunks = [...preview.model.hunks].sort((a, b) => a.start - b.start);
    const hunk = hunks.find((h) => line >= h.start && line < h.start + Math.max(1, hunkLength(h)))
      ?? hunks.find((h) => h.start >= line)
      ?? hunks[0];
    return { key, preview, hunk };
  }

  private async decideAtCursor(accept: boolean): Promise<void> {
    const target = this.blockAtCursor();
    if (!target) {
      return;
    }
    await this.andNext(target.key, () => this.decide(target.key, target.hunk.id, accept));
    if (this.previews.has(target.key)) {
      await this.move(0);
    }
  }

  /** Moves the cursor to the next (1) or previous (-1) block, or to the nearest one (0). */
  private async move(direction: number): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const preview = editor && this.previews.get(editor.document.uri.toString());
    if (!editor || !preview || preview.model.done) {
      return;
    }
    const line = editor.selection.active.line;
    const starts = preview.model.hunks.map((h) => h.start).sort((a, b) => a - b);
    const target = direction > 0
      ? starts.find((s) => s > line) ?? starts[0]
      : direction < 0
        ? [...starts].reverse().find((s) => s < line) ?? starts[starts.length - 1]
        : starts.find((s) => s >= line) ?? starts[starts.length - 1];
    const position = new vscode.Position(target, 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    const sorted = [...preview.model.hunks].sort((a, b) => a.start - b.start);
    const index = sorted.findIndex((h) => h.start === target);
    if (direction !== 0 && index >= 0) {
      announce(`${t("Change {0} of {1}", index + 1, sorted.length)}. ${spoken(sorted[index])}. ${t("Alt+Y keeps it, Alt+N discards it.")}`);
    }
  }

  private updateContextKey(): void {
    const editor = vscode.window.activeTextEditor;
    const has = Boolean(editor && this.previews.get(editor.document.uri.toString())?.model.hunks.length);
    void vscode.commands.executeCommand("setContext", "patogramer.blocksInEditor", has);
  }

  private async withdraw(preview: Preview): Promise<void> {
    for (const hunk of [...preview.model.hunks].sort((a, b) => b.start - a.start)) {
      await this.applyLineEdit(preview, preview.model.reject(hunk.id));
    }
    this.previews.delete(preview.uri.toString());
    if (preview.created && normalize((await readCurrent(preview.uri)) ?? "") === "") {
      const remove = new vscode.WorkspaceEdit();
      remove.deleteFile(preview.uri, { ignoreIfNotExists: true });
      await this.edit(remove);
    }
    this.refresh();
  }

  private async reveal(preview: Preview, focus: boolean): Promise<void> {
    const document = await openDocument(preview.uri);
    const first = preview.model.hunks[0]?.start ?? 0;
    const at = new vscode.Range(first, 0, first, 0);
    await vscode.window.showTextDocument(document, { preview: false, preserveFocus: !focus, selection: at });
  }

  /** The developer typed (or undid) in a previewed file: blocks follow their lines. */
  private documentChanged(event: vscode.TextDocumentChangeEvent): void {
    if (this.selfEdits > 0 || event.contentChanges.length === 0) {
      return;
    }
    const preview = this.previews.get(event.document.uri.toString());
    if (!preview) {
      return;
    }
    const changes = [...event.contentChanges].sort((a, b) => b.range.start.compareTo(a.range.start));
    for (const change of changes) {
      const { start, end } = change.range;
      preview.model.externalChange(start.line, start.character, end.line, end.character, (change.text.match(/\n/g) ?? []).length);
    }
    void this.afterDecision(preview);
  }

  private documentClosed(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    if (this.previews.delete(key)) {
      this.refresh(); // its change stays pending in the panel
    }
  }

  private refresh(): void {
    this.updateContextKey();
    this.decorateAll();
    this.lensesChanged.fire();
    this.onChanged();
  }

  /** On every colored line: what the change is, the lines before it, and Keep / Discard. */
  private hover(document: vscode.TextDocument, hunk: Hunk): vscode.MarkdownString {
    const key = document.uri.toString();
    const args = encodeURIComponent(JSON.stringify([key, hunk.id]));
    const hover = new vscode.MarkdownString(undefined, true);
    hover.isTrusted = { enabledCommands: ["patogramer.acceptBlock", "patogramer.rejectBlock"] };
    hover.appendMarkdown(`**Patogramer** · ${describeHunk(hunk)}\n\n`);
    hover.appendMarkdown(`[$(check) ${t("Keep")}](command:patogramer.acceptBlock?${args} "${KEY.accept}") &nbsp;&nbsp; `);
    hover.appendMarkdown(`[$(discard) ${t("Discard")}](command:patogramer.rejectBlock?${args} "${KEY.reject}")\n\n`);
    if (hunk.kind === "modify") {
      hover.appendMarkdown(`${t("Before the change:")}\n`).appendCodeblock(hunk.oldLines.join("\n"), document.languageId);
    } else if (hunk.kind === "delete") {
      hover.appendMarkdown(t("Keep removes these lines; Discard leaves them."));
    }
    return hover;
  }

  private changesOf(hunk: Hunk): LineChange[] {
    let changes = this.changes.get(hunk);
    if (!changes) {
      changes = changedWords(hunk.oldLines, hunk.newLines);
      this.changes.set(hunk, changes);
    }
    return changes;
  }

  /** The words that change in a modified block, and what each of its lines was. */
  private insideOf(hunk: Hunk): { words: vscode.Range[]; was: vscode.DecorationOptions[] } {
    const words: vscode.Range[] = [];
    const notes = new Map<number, string>();
    const changes = this.changesOf(hunk);
    changes.forEach(({ old, pieces, oldAt }, i) => {
      if (old === undefined) {
        return;
      }
      words.push(...pieces.map((p) => new vscode.Range(hunk.start + i, p.start, hunk.start + i, p.end)));
      notes.set(i, t("was: {0}", around(old, oldAt)));
    });
    const gone = hunk.oldLines.length - notes.size;
    if (gone > 0) {
      const more = notes.size ? t("{0} more line(s) before", gone) : `${t("was: {0}", around(hunk.oldLines[0], 0))}${gone > 1 ? ` (+${gone - 1})` : ""}`;
      notes.set(0, [notes.get(0), more].filter(Boolean).join(" · "));
    }
    const was = [...notes].map(([i, text]) => ({
      range: new vscode.Range(hunk.start + i, Number.MAX_SAFE_INTEGER, hunk.start + i, Number.MAX_SAFE_INTEGER),
      renderOptions: { after: { contentText: `   ${text}`, color: new vscode.ThemeColor("editorCodeLens.foreground"), fontStyle: "italic" } },
    }));
    return { words, was };
  }

  private decorateAll(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const preview = this.previews.get(editor.document.uri.toString());
      const ranges: Record<Hunk["kind"], vscode.DecorationOptions[]> = { add: [], delete: [], modify: [] };
      const words: vscode.Range[] = [];
      const was: vscode.DecorationOptions[] = [];
      for (const hunk of preview?.model.hunks ?? []) {
        const length = hunkLength(hunk);
        const range = new vscode.Range(hunk.start, 0, hunk.start + length - 1, 0);
        const hover = this.hover(editor.document, hunk);
        if (hunk.kind === "modify") {
          ranges.modify.push({ range, hoverMessage: hover });
          const inside = this.insideOf(hunk);
          words.push(...inside.words);
          was.push(...inside.was);
        } else {
          ranges[hunk.kind].push({ range, hoverMessage: hover });
        }
      }
      for (const kind of ["add", "delete", "modify"] as const) {
        editor.setDecorations(this.styles[kind], ranges[kind]);
      }
      editor.setDecorations(this.words, words);
      editor.setDecorations(this.was, was);
    }
  }
}

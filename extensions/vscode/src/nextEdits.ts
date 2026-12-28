// The next edit: after the developer changes something, the place of the same file that should change too. It is shown
// there, and Tab goes to it and then accepts it. Esc takes it away.
import * as vscode from "vscode";
import { t } from "./core/i18n";
import type { RecentEdit } from "./core/models";
import { MAX_FILE_BYTES, normalize } from "./core/workspace";
import { settings } from "./host";
import type { TypingHelp } from "./typingHelp";

const PAUSE_MS = 700;
const MAX_TEXT = 40_000;
const WINDOW_LINES = 300;
const MAX_SHOWN = 100;
const CONTEXT_KEY = "devfactory.nextEdit";

interface Shown {
  document: vscode.TextDocument;
  version: number;
  line: number;
  old: string[];
  new: string[];
}

export class NextEdits implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[];
  private readonly removed = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: new vscode.ThemeColor("diffEditor.removedLineBackground") });
  private readonly added = vscode.window.createTextEditorDecorationType({ after: { color: new vscode.ThemeColor("editorGhostText.foreground"), fontStyle: "italic", margin: "0 0 0 2em" } });
  private readonly hint = vscode.window.createTextEditorDecorationType({ after: { color: new vscode.ThemeColor("editorCodeLens.foreground"), margin: "0 0 0 2em" } });
  private shown: Shown | undefined;
  private timer: NodeJS.Timeout | undefined;
  private asking: AbortController | undefined;
  /** What the developer said no to, and the last question: neither is repeated. */
  private readonly unwanted = new Set<string>();
  private lastAsked = "";

  constructor(private readonly help: TypingHelp) {
    this.disposables = [
      this.removed, this.added, this.hint,
      vscode.workspace.onDidChangeTextDocument((event) => this.changed(event)),
      vscode.window.onDidChangeActiveTextEditor(() => this.clear()),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => textEditor.document === this.shown?.document && this.draw()),
      vscode.commands.registerCommand("devfactory.nextEdit", () => this.next()),
      vscode.commands.registerCommand("devfactory.dismissNextEdit", () => this.dismiss()),
    ];
  }

  dispose(): void {
    this.clear();
    this.disposables.forEach((d) => d.dispose());
  }

  /** What is being suggested, for the tests. */
  get current(): { line: number; old: string[]; new: string[] } | undefined {
    return this.shown;
  }

  private changed({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent): void {
    if (!contentChanges.length || document !== vscode.window.activeTextEditor?.document) {
      return;
    }
    this.clear();
    if (reason === undefined && settings().nextEdits && this.help.clientFor(document, "next_edit")) { // not when undoing
      this.timer = setTimeout(() => void this.ask(document), PAUSE_MS);
    }
  }

  /** Asks for the next edit now. */
  async ask(document: vscode.TextDocument): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const client = this.help.clientFor(document, "next_edit");
    if (!client || editor?.document !== document || document.getText().length > MAX_FILE_BYTES) {
      return;
    }
    const caret = editor.selection.active.line;
    const edits = this.help.editsAt(document, caret);
    const name = this.help.nameOf(document);
    if (!worthAsking(edits, name)) {
      return;
    }
    const { first, text } = windowOf(document, caret);
    const question = `${name}\n${JSON.stringify(edits)}\n${text}`;
    if (question === this.lastAsked) {
      return;
    }
    this.lastAsked = question;
    const { version } = document;
    const abort = this.asking = new AbortController();
    try {
      const found = await client.nextEdit({ path: name, text, line: caret - first, edits }, abort.signal);
      this.help.spent(found.tokens);
      if (abort.signal.aborted || document.version !== version || !found.old?.length || this.unwanted.has(keyOf(name, found.old, found.new ?? []))) {
        return;
      }
      this.shown = { document, version, line: first + found.line, old: found.old, new: found.new ?? [] };
      this.help.log.count("nextShown");
      void vscode.commands.executeCommand("setContext", CONTEXT_KEY, true);
      this.draw();
    } catch (error) {
      if (!abort.signal.aborted) {
        this.help.failed(error);
      }
    }
  }

  /** Goes to the edit; if the cursor is already there, accepts it. */
  private async next(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const shown = this.shown;
    if (!shown || editor?.document !== shown.document || shown.document.version !== shown.version) {
      this.clear();
      return;
    }
    if (!isAt(editor, shown)) {
      const position = new vscode.Position(shown.line, shown.document.lineAt(shown.line).firstNonWhitespaceCharacterIndex);
      editor.selection = new vscode.Selection(position, position);
      editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      return;
    }
    const last = shown.line + shown.old.length - 1;
    const end = shown.document.lineAt(last).range.end;
    // Without anything in their place, the lines go whole.
    const range = shown.new.length || last + 1 >= shown.document.lineCount ? new vscode.Range(shown.line, 0, last, end.character) : new vscode.Range(shown.line, 0, last + 1, 0);
    this.clear();
    if (await editor.edit((edit) => edit.replace(range, shown.new.join("\n")))) {
      this.help.log.count("nextAccepted");
    }
  }

  private dismiss(): void {
    if (this.shown) {
      this.unwanted.add(keyOf(this.help.nameOf(this.shown.document), this.shown.old, this.shown.new));
    }
    this.clear();
  }

  private clear(): void {
    clearTimeout(this.timer);
    this.asking?.abort();
    if (this.shown) {
      this.shown = undefined;
      void vscode.commands.executeCommand("setContext", CONTEXT_KEY, false);
      this.draw();
    }
  }

  private draw(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const shown = editor.document === this.shown?.document ? this.shown : undefined;
      if (!shown) {
        [this.removed, this.added, this.hint].forEach((type) => editor.setDecorations(type, []));
        continue;
      }
      const last = shown.line + shown.old.length - 1;
      const at = isAt(editor, shown);
      const first = (shown.new.find((line) => line.trim()) ?? "").trim();
      const text = first ? `→ ${first.slice(0, MAX_SHOWN)}${shown.new.length > 1 ? " …" : ""}` : t("→ (deleted)");
      const whole = new vscode.MarkdownString().appendCodeblock([...shown.old.map((l) => `- ${l}`), ...shown.new.map((l) => `+ ${l}`)].join("\n"), "diff");
      const range = new vscode.Range(shown.line, 0, last, Number.MAX_SAFE_INTEGER);
      editor.setDecorations(this.removed, [{ range, hoverMessage: whole }]);
      editor.setDecorations(this.added, [{ range: endOf(editor.document, last), renderOptions: { after: { contentText: `${text}${at ? `   ${t("Tab accepts it, Esc does not")}` : ""}` } } }]);
      editor.setDecorations(this.hint, at ? [] : [{ range: endOf(editor.document, editor.selection.active.line), renderOptions: { after: { contentText: t("Tab: next edit, line {0}", shown.line + 1) } } }]);
    }
  }
}

const keyOf = (name: string, old: string[], now: string[]) => JSON.stringify([name, old, now]);

const endOf = (document: vscode.TextDocument, line: number) => {
  const { end } = document.lineAt(Math.min(line, document.lineCount - 1)).range;
  return new vscode.Range(end, end);
};

const isAt = (editor: vscode.TextEditor, { line, old }: Shown) => editor.selection.active.line >= line && editor.selection.active.line < line + old.length;

/** Only what replaces something in this file asks for more edits: new code seldom does. */
function worthAsking(edits: RecentEdit[], name: string): boolean {
  const last = edits.at(-1);
  return last !== undefined && last.path === name && Boolean(last.before.trim()) && Boolean(last.after.trim());
}

/** The file, or the lines around the cursor if it is long. */
function windowOf(document: vscode.TextDocument, caret: number): { first: number; text: string } {
  const all = normalize(document.getText());
  if (all.length <= MAX_TEXT) {
    return { first: 0, text: all };
  }
  const lines = all.split("\n");
  for (let around = WINDOW_LINES; around > 0; around = Math.floor(around / 2)) {
    const first = Math.max(0, caret - around);
    const text = lines.slice(first, caret + around).join("\n");
    if (text.length <= MAX_TEXT) {
      return { first, text };
    }
  }
  return { first: caret, text: lines[caret].slice(0, MAX_TEXT) };
}

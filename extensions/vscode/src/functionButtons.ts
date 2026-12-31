// "Explain · Tests · Fix · More…" above the functions, and the one that resolves each conflict of Git. The extension of
// each language says where the functions are.
import * as vscode from "vscode";
import type { Controller } from "./controller";
import { CodeBlock, blockAt } from "./core/functions";
import { conflictsIn } from "./core/conflicts";
import { t } from "./core/i18n";
import { ModeId, explainText, modeText, settings } from "./host";

const KINDS = new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor, vscode.SymbolKind.Class, vscode.SymbolKind.Struct]);
/** The cursor has stopped: moving through the file does not redraw it at every line. */
const PAUSE_MS = 250;
/** The extension of a language takes a while to start: a file with no functions is looked at again, a few times. */
const AGAIN_MS = 3000;
const TIMES = 5;

type Action = Extract<ModeId, "ask" | "tests" | "fix" | "refactor" | "document" | "agent"> | "why";

export class FunctionButtonsProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  private readonly disposables: vscode.Disposable[];
  /** The function with buttons now, to redraw only when it is another. */
  private shown = "";
  private pause: NodeJS.Timeout | undefined;
  private again: NodeJS.Timeout | undefined;

  constructor(private readonly controller: Controller, private readonly reveal: (text?: string) => Promise<void>) {
    this.disposables = [
      this.changed,
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, this),
      vscode.commands.registerCommand("devfactory.functionAction", (uri: vscode.Uri, block: CodeBlock, action: Action) => this.run(uri, block, action)),
      vscode.commands.registerCommand("devfactory.functionMore", (uri: vscode.Uri, block: CodeBlock) => this.more(uri, block)),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
        clearTimeout(this.pause);
        this.pause = setTimeout(() => void this.moved(textEditor), PAUSE_MS);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("devfactory") && this.changed.fire()),
      controller.onDidChange(() => {
        if (this.hidden !== this.wasHidden) {
          this.changed.fire();
        }
      }),
    ];
  }

  dispose(): void {
    clearTimeout(this.pause);
    clearTimeout(this.again);
    this.disposables.forEach((d) => d.dispose());
  }

  private wasHidden = false;
  private readonly tries = new WeakMap<vscode.TextDocument, number>();

  private async blocks(document: vscode.TextDocument): Promise<CodeBlock[]> {
    const blocks = await blocksOf(document);
    const tries = this.tries.get(document) ?? 0;
    if (!blocks.length && tries < TIMES) {
      this.tries.set(document, tries + 1);
      clearTimeout(this.again);
      this.again = setTimeout(() => this.changed.fire(), AGAIN_MS);
    }
    return blocks;
  }

  /** While there are changes to decide in the files, those buttons are the ones that matter. */
  private get hidden(): boolean {
    return this.controller.proposals.blocksLeft() > 0;
  }

  private async moved(editor: vscode.TextEditor): Promise<void> {
    if (settings().functionButtons !== "cursor" || editor.document.uri.scheme !== "file") {
      return;
    }
    const block = blockAt(await blocksOf(editor.document), editor.selection.active.line);
    if (keyOf(editor.document, block) !== this.shown) {
      this.changed.fire();
    }
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const where = settings().functionButtons;
    this.wasHidden = this.hidden;
    if (this.hidden) {
      return [];
    }
    const conflicts = conflictsIn(document.getText());
    if (conflicts.length) { // nothing else matters until they are resolved
      return conflicts.map((line) => new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
        title: t("Resolve with Patogramer"), tooltip: t("Proposes how to join both sides of every conflict of this file, and says what each one wanted"), command: "devfactory.resolveConflicts", arguments: [document.uri],
      }));
    }
    if (where === "off") {
      return [];
    }
    const blocks = await this.blocks(document);
    if (where === "all") {
      return blocks.flatMap((block) => buttons(document, block));
    }
    const editor = vscode.window.visibleTextEditors.find((e) => e.document === document);
    const block = editor && blockAt(blocks, editor.selection.active.line);
    if (editor === vscode.window.activeTextEditor) {
      this.shown = keyOf(document, block);
    }
    return block ? buttons(document, block) : [];
  }

  private async run(uri: vscode.Uri, block: CodeBlock, action: Action): Promise<void> {
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document);
    const range = new vscode.Range(block.start, 0, block.end, 0);
    if (action === "agent") {
      this.controller.shortcuts.select(editor, range);
      await this.controller.tabs.setMode("agent");
      await this.reveal(`${t("In {0}:", block.name)} `); // the task is for the developer to write
      return;
    }
    await this.reveal();
    if (action === "why") {
      await this.controller.shortcuts.whyIsThis(editor, new vscode.Range(block.start, 0, block.end, 1));
      return;
    }
    await this.controller.shortcuts.runOn(editor, range, action, textOf(document, range, block.name, action));
  }

  private async more(uri: vscode.Uri, block: CodeBlock): Promise<void> {
    const items = [
      ...(["refactor", "document"] as const).map((action) => ({ label: modeText(action).label, action })),
      { label: t("Why is it like this? (Git)"), action: "why" as const },
      { label: t("Give it to the agent"), action: "agent" as const },
    ];
    const chosen = await vscode.window.showQuickPick(items, { title: block.name, placeHolder: t("What to do with {0}", block.name) });
    if (chosen) {
      await this.run(uri, block, chosen.action);
    }
  }
}

function textOf(document: vscode.TextDocument, range: vscode.Range, name: string, action: Action): string {
  if (action === "ask") {
    return explainText();
  }
  if (action !== "fix") {
    return "";
  }
  const wrong = vscode.languages.getDiagnostics(document.uri).some((d) => d.severity === vscode.DiagnosticSeverity.Error && range.contains(d.range.start));
  return wrong ? t("Fix the errors marked in {0}.", name) : t("Look for bugs in {0} and fix them.", name);
}

const keyOf = (document: vscode.TextDocument, block: CodeBlock | undefined) => (block ? `${document.uri} ${block.line} ${block.name}` : "");

function buttons({ uri }: vscode.TextDocument, block: CodeBlock): vscode.CodeLens[] {
  const at = new vscode.Range(block.line, 0, block.line, 0);
  const button = (title: string, tooltip: string, action: Action) => new vscode.CodeLens(at, { title, tooltip, command: "devfactory.functionAction", arguments: [uri, block, action] });
  return [
    button(t("Explain"), t("Patogramer: explain {0}", block.name), "ask"),
    button(modeText("tests").label, t("Patogramer: write tests for {0}", block.name), "tests"),
    button(modeText("fix").label, t("Patogramer: look for bugs in {0}", block.name), "fix"),
    new vscode.CodeLens(at, { title: t("More…"), tooltip: t("Refactor, document or give it to the agent"), command: "devfactory.functionMore", arguments: [uri, block] }),
  ];
}

async function blocksOf(document: vscode.TextDocument): Promise<CodeBlock[]> {
  const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[] | undefined>("vscode.executeDocumentSymbolProvider", document.uri);
  const blocks: CodeBlock[] = [];
  const add = (symbol: vscode.DocumentSymbol) => {
    // Some languages only say where the name is: too little to know what is in the function.
    if (KINDS.has(symbol.kind) && symbol.range && symbol.range.end.line > symbol.range.start.line) {
      blocks.push({ name: symbol.name, line: (symbol.selectionRange ?? symbol.range).start.line, start: symbol.range.start.line, end: symbol.range.end.line });
    }
    symbol.children?.forEach(add);
  };
  symbols?.forEach(add);
  return blocks;
}

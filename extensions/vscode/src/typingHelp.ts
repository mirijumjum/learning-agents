// What the suggestions while typing share (the code in grey and the next edit): when they may ask, what they tell the
// model about the project, and what they have used.
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Connection } from "./connection";
import { decode } from "./core/encoding";
import { t } from "./core/i18n";
import type { CompleteRequest, SourceFile } from "./core/models";
import { RecentEdits } from "./core/recentEdits";
import { restAfter } from "./core/rest";
import { ApiError, DevFactoryApi } from "./core/serverClient";
import { bestSnippets } from "./core/snippets";
import { Suggestions } from "./core/suggestions";
import { mayHoldSecrets, samePath } from "./core/workspace";
import { describe, settings } from "./host";
import { relatedFiles } from "./related";

const AROUND_LINES = 30;
/** The files that the open one uses are looked for again after this. */
const RELATED_MS = 30_000;
const MAX_OPEN_FILES = 6;
const MAX_HELP_CHARS = 100_000;
/** A rest shorter than this is not worth telling. */
const SHORT_REST_MS = 60_000;

export class TypingHelp implements vscode.Disposable {
  readonly edits = new RecentEdits();
  private readonly disposables: vscode.Disposable[];
  private readonly statusItem: vscode.StatusBarItem;
  private restUntil = 0;
  /** How many times in a row the server has failed. */
  private failures = 0;
  /** The files that a document uses, looked for without making anybody wait. */
  private related: { uri: string; at: number; files: SourceFile[] } | undefined;
  private wakeUp: NodeJS.Timeout | undefined;

  constructor(
    private readonly connection: Connection,
    readonly log: Suggestions,
    private readonly rootFor: (full: string) => string,
    /** Whether a file shows changes to be decided: what is typed then is not the developer's. */
    private readonly hasProposal: (document: vscode.TextDocument) => boolean,
    private readonly redraw: () => void,
  ) {
    this.statusItem = vscode.window.createStatusBarItem("devfactory.suggestions", vscode.StatusBarAlignment.Right, 49);
    this.statusItem.name = t("Patogramer: suggestions while typing");
    this.statusItem.command = "devfactory.suggestions";
    this.disposables = [
      this.statusItem,
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (document.uri.scheme !== "file" || !contentChanges.length) {
          return;
        }
        // Only what the developer types counts: not what a proposal or another tool writes.
        if (!settings().completions || this.hasProposal(document) || document !== vscode.window.activeTextEditor?.document) {
          this.edits.forget(document.uri.fsPath);
        } else {
          this.edits.changed(document.uri.fsPath, document.getText());
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => this.edits.forget(document.uri.fsPath)),
    ];
  }

  dispose(): void {
    clearTimeout(this.wakeUp);
    this.disposables.forEach((d) => d.dispose());
  }

  /** The open file as it is before the developer changes it. */
  private look(): void {
    const document = vscode.window.activeTextEditor?.document;
    if (settings().completions && document?.uri.scheme === "file" && !this.edits.knows(document.uri.fsPath)) {
      this.edits.seen(document.uri.fsPath, document.getText());
    }
  }

  /** The path that is sent. That of a file outside the open folders is a full one, and those are never asked about. */
  nameOf(document: vscode.TextDocument): string {
    return vscode.workspace.asRelativePath(document.uri, false).replace(/\\/g, "/");
  }

  /** Who to ask about a document, or undefined if nothing should be suggested there now. */
  clientFor(document: vscode.TextDocument, feature: "complete" | "next_edit", asked = false): DevFactoryApi | undefined {
    const { client, info, who } = this.connection;
    const { completions, completionsOffFor } = settings();
    const name = this.nameOf(document);
    const may = completions && who && info?.features?.includes(feature) && (asked || (Date.now() >= this.restUntil && this.log.paused() === undefined && !completionsOffFor.includes(document.languageId)))
      && !/^([a-z]:|\/)/i.test(name) && !mayHoldSecrets(name);
    return may ? client : undefined;
  }

  /** What the developer has just changed, the latest last. Nothing of files that may hold secrets. */
  editsAt(document: vscode.TextDocument, line: number) {
    return this.edits.list(document.uri.fsPath, line).flatMap((edit) => {
      const name = this.nameOf({ uri: vscode.Uri.file(edit.path) } as vscode.TextDocument);
      return /^([a-z]:|\/)/i.test(name) || mayHoldSecrets(name) ? [] : [{ ...edit, path: name }];
    });
  }

  /** What helps to complete the code at a place: pieces of other files, and the latest edits. */
  contextAt(document: vscode.TextDocument, position: vscode.Position): Pick<CompleteRequest, "context" | "edits"> {
    if (!settings().completionsContext) {
      return {};
    }
    const around = document.getText(new vscode.Range(Math.max(0, position.line - AROUND_LINES), 0, position.line + AROUND_LINES, 0));
    const related = this.relatedTo(document);
    const open = vscode.workspace.textDocuments
      .filter((d) => d !== document && d.uri.scheme === "file" && !d.isClosed && d.languageId === document.languageId && d.getText().length <= MAX_HELP_CHARS)
      .slice(-MAX_OPEN_FILES)
      .map((d) => ({ path: this.nameOf(d), content: d.getText() }));
    const files = [...open, ...related.filter((f) => !open.some((o) => samePath(o.path, f.path)))].filter((f) => !/^([a-z]:|\/)/i.test(f.path) && !mayHoldSecrets(f.path));
    return { context: bestSnippets(around, files), edits: this.editsAt(document, position.line) };
  }

  /** The files a document uses, as far as they are known; they are looked for again for the next time. */
  private relatedTo(document: vscode.TextDocument): SourceFile[] {
    const uri = document.uri.toString();
    const known = this.related?.uri === uri ? this.related : undefined;
    const editor = vscode.window.activeTextEditor;
    if (editor?.document === document && (!known || Date.now() - known.at > RELATED_MS)) {
      const mine = this.related = { uri, at: Date.now(), files: known?.files ?? [] };
      const root = this.rootFor(document.uri.fsPath);
      void relatedFiles(editor, root).then((names) => {
        mine.files = names.flatMap((name) => {
          const full = path.join(root, name);
          return fs.statSync(full).size <= MAX_HELP_CHARS ? [{ path: this.nameOf({ uri: vscode.Uri.file(full) } as vscode.TextDocument), content: decode(fs.readFileSync(full))?.text ?? "" }] : [];
        });
      }).catch(() => undefined); // it goes without them
    }
    return known?.files ?? [];
  }

  /** The server has answered. */
  spent(tokens: number): void {
    if (this.failures) {
      this.failures = 0;
      this.refresh();
    }
    this.connection.spent(tokens);
    this.log.count("tokens", tokens);
  }

  /** The server cannot, or this month's tokens are used up: no more questions for a while. */
  failed(error: unknown): void {
    const status = error instanceof ApiError ? error.status : undefined;
    this.restUntil = Date.now() + restAfter(++this.failures, status);
    if (status === 429) {
      vscode.window.setStatusBarMessage(`Patogramer: ${describe(error)}`, 10_000);
    }
    console.warn(t("Patogramer could not suggest code: {0}", describe(error)));
    this.refresh();
  }

  // --- What the developer chooses -------------------------------------------------------------------
  pause(on: boolean): void {
    this.log.pause(on);
    this.restUntil = 0;
    this.failures = 0;
    clearTimeout(this.wakeUp);
    const until = this.log.paused();
    if (until) {
      this.wakeUp = setTimeout(() => this.redraw(), until - Date.now() + 100);
    }
  }

  /** Whether to suggest in the language of the open file. */
  async useLanguage(id: string, on: boolean): Promise<void> {
    const others = settings().completionsOffFor.filter((language) => language !== id);
    await vscode.workspace.getConfiguration("devfactory").update("completionsOffFor", on ? others : [...others, id], vscode.ConfigurationTarget.Global);
  }

  /** The state of the page of the panel. */
  view() {
    const { completions, completionsContext, completionsOffFor, nextEdits } = settings();
    const document = vscode.window.activeTextEditor?.document;
    return {
      on: completions, next: nextEdits, nextAvailable: Boolean(this.connection.info?.features?.includes("next_edit")), context: completionsContext,
      pausedUntil: this.log.paused(), language: document?.uri.scheme === "file" ? document.languageId : "", off: completionsOffFor, week: this.log.week(),
    };
  }

  /** The icon at the bottom, only if the server can; and the file that is open now. */
  refresh(): void {
    this.look();
    if (!this.connection.info?.features?.includes("complete")) {
      this.statusItem.hide();
      return;
    }
    const { completions, completionsOffFor } = settings();
    const language = vscode.window.activeTextEditor?.document.languageId ?? "";
    const until = this.log.paused();
    const [icon, state] = !completions ? ["$(circle-slash)", t("off")]
      : until ? ["$(debug-pause)", t("paused until {0}", new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))]
        : completionsOffFor.includes(language) ? ["$(circle-slash)", t("off for {0}", language)]
          : this.restUntil - Date.now() > SHORT_REST_MS ? ["$(warning)", t("resting for a few minutes: the server failed")]
            : ["$(sparkle)", t("on")];
    this.statusItem.text = icon;
    this.statusItem.tooltip = `${t("Patogramer: suggestions while typing")}: ${state}`;
    this.statusItem.accessibilityInformation = { label: this.statusItem.tooltip, role: "button" };
    this.statusItem.show();
  }
}

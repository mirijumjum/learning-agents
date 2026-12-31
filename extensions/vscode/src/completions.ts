// Code in grey at the cursor while the developer types (Tab accepts it). Off unless they switch it on: it asks the
// model very often.
import * as vscode from "vscode";
import { Suggested, leftOf } from "./core/completion";
import { t } from "./core/i18n";
import { MAX_FILE_BYTES, normalize } from "./core/workspace";
import type { TypingHelp } from "./typingHelp";

const BEFORE_CHARS = 6000;
const AFTER_CHARS = 2000;
/** The developer has stopped typing. */
const PAUSE_MS = 300;
const REMEMBERED = 50;

export class Completions implements vscode.InlineCompletionItemProvider, vscode.Disposable {
  private readonly disposables: vscode.Disposable[];
  /** The latest answers, by the code around the cursor: going back and forth asks nothing again. */
  private readonly known = new Map<string, Suggested & { name: string }>();

  constructor(private readonly help: TypingHelp) {
    this.disposables = [vscode.languages.registerInlineCompletionItemProvider({ scheme: "file" }, this)];
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  async provideInlineCompletionItems(document: vscode.TextDocument, position: vscode.Position, context: vscode.InlineCompletionContext, token: vscode.CancellationToken): Promise<vscode.InlineCompletionItem[]> {
    const asked = context.triggerKind === vscode.InlineCompletionTriggerKind.Invoke;
    const text = document.getText();
    const client = this.help.clientFor(document, "complete", asked);
    if (!client || text.length > MAX_FILE_BYTES) {
      return [];
    }
    // In the middle of a word or of a line with more code there is little to add.
    const rest = document.lineAt(position).text.slice(position.character);
    if (!asked && /^\w|\w.*\w/.test(rest)) {
      return [];
    }
    const name = this.help.nameOf(document);
    const at = document.offsetAt(position);
    const before = normalize(text.slice(Math.max(0, at - BEFORE_CHARS), at));
    const after = normalize(text.slice(at, at + AFTER_CHARS));
    if (!before.trim()) {
      return [];
    }
    const key = `${name}\n${before}\0${after}`;
    const last = [...this.known.values()].at(-1);
    let found = this.known.get(key)?.text ?? (last?.name === name ? leftOf(last, { before, after }) : undefined);
    if (found === undefined) {
      await new Promise((resolve) => setTimeout(resolve, asked ? 0 : PAUSE_MS));
      if (token.isCancellationRequested) {
        return [];
      }
      const abort = new AbortController();
      const cancel = token.onCancellationRequested(() => abort.abort());
      try {
        const { text: answer, tokens } = await client.complete({ path: name, before, after, ...this.help.contextAt(document, position) }, abort.signal);
        this.help.spent(tokens);
        found = answer;
      } catch (error) {
        if (!abort.signal.aborted) {
          this.help.failed(error);
        }
        return [];
      } finally {
        cancel.dispose();
      }
      if (found && !token.isCancellationRequested) {
        this.help.log.count("shown");
      }
    }
    this.known.delete(key);
    this.known.set(key, { name, before, after, text: found });
    if (this.known.size > REMEMBERED) {
      this.known.delete(this.known.keys().next().value!);
    }
    const accepted = { command: "patogramer.completionAccepted", title: t("Suggestion accepted") };
    return found && !token.isCancellationRequested ? [new vscode.InlineCompletionItem(found, new vscode.Range(position, position), accepted)] : [];
  }
}

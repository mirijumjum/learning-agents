// Chat in the editor: Ctrl+I opens a box under the selected lines (a comment thread) to ask about them or
// to ask for a change, without going to the panel. The answer appears in the box; a change appears in the
// file in colors, as from the panel.
import * as vscode from "vscode";
import type { Controller } from "./controller";
import { t } from "./core/i18n";
import type { ModeId } from "./host";

const CONTROLLER_ID = "patogramer-inline";

/** A message in the box. */
class Note implements vscode.Comment {
  mode = vscode.CommentMode.Preview;
  contextValue = "";
  constructor(public body: string | vscode.MarkdownString, public author: vscode.CommentAuthorInformation) {}
}

export class InlineChat implements vscode.Disposable {
  private readonly comments: vscode.CommentController;
  private readonly threads = new Set<vscode.CommentThread>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly duck: vscode.Uri;

  constructor(private readonly controller: Controller, extensionUri: vscode.Uri) {
    this.duck = vscode.Uri.joinPath(extensionUri, "media", "icon.png");
    this.comments = vscode.comments.createCommentController(CONTROLLER_ID, "Patogramer");
    this.comments.options = {
      prompt: t("Ask Patogramer about these lines, or ask for a change"),
      placeHolder: t("For example: why can this fail? / add validation for b"),
    };
    // Only where a box is open, so no "+" appears in the margin of other lines.
    this.comments.commentingRangeProvider = {
      provideCommentingRanges: (document) => [...this.threads].filter((th) => th.uri.toString() === document.uri.toString()).map((th) => th.range!).filter(Boolean),
    };
    this.disposables.push(
      this.comments,
      vscode.commands.registerCommand("patogramer.inlineChat", () => this.open()),
      vscode.commands.registerCommand("patogramer.inlineChat.change", (reply: vscode.CommentReply) => this.send(reply, "edit")),
      vscode.commands.registerCommand("patogramer.inlineChat.ask", (reply: vscode.CommentReply) => this.send(reply, "ask")),
      vscode.commands.registerCommand("patogramer.inlineChat.close", (thread: vscode.CommentThread) => this.close(thread)),
    );
  }

  dispose(): void {
    this.threads.forEach((th) => th.dispose());
    this.disposables.forEach((d) => d.dispose());
  }

  /** Opens a box under the selection (or the cursor's line) of the active editor. */
  open(editor = vscode.window.activeTextEditor): vscode.CommentThread | undefined {
    if (!editor || editor.document.uri.scheme !== "file") {
      void vscode.window.showInformationMessage(t("Open a file to ask Patogramer about it."));
      return undefined;
    }
    for (const old of [...this.threads].filter((th) => th.uri.toString() === editor.document.uri.toString())) {
      this.close(old);
    }
    const { start, end } = editor.selection;
    const last = end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
    const range = new vscode.Range(start.line, 0, last, 0);
    const thread = this.comments.createCommentThread(editor.document.uri, range, []);
    thread.label = "Patogramer";
    thread.canReply = true;
    thread.contextValue = "patogramer-inline";
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    this.threads.add(thread);
    return thread;
  }

  close(thread: vscode.CommentThread | undefined): void {
    if (thread && this.threads.delete(thread)) {
      thread.dispose();
    }
  }

  private say(thread: vscode.CommentThread, body: string | vscode.MarkdownString, you = false): Note {
    const note = new Note(body, you ? { name: t("You") } : { name: "Patogramer", iconPath: this.duck });
    thread.comments = [...thread.comments, note];
    return note;
  }

  private refresh(thread: vscode.CommentThread): void {
    thread.comments = [...thread.comments];
  }

  /** Sends what was typed in the box: a question (the answer appears in the box) or a change (in the file). */
  async send(reply: vscode.CommentReply, mode: ModeId): Promise<void> {
    const { thread } = reply;
    const text = reply.text.trim();
    if (!text) {
      return;
    }
    await this.controller.tabs.setMode(mode); // in the chat, if the Agent tab was open
    if (this.controller.isBusy) {
      void vscode.window.showInformationMessage(t("Patogramer is already working in this chat: wait, press Cancel or open a new one."));
      return;
    }
    const document = await vscode.workspace.openTextDocument(thread.uri);
    const editor = await vscode.window.showTextDocument(document, { preserveFocus: false });
    this.say(thread, text, true);
    const waiting = this.say(thread, mode === "ask" ? `_${t("Thinking about the answer…")}_` : `_${t("Preparing the proposal…")}_`);
    const chat = this.controller.history.current; // another one may be opened while this is answered
    const last = () => chat.entries.at(-1);
    const asked = last();
    // While a streamed answer arrives, show it in the box too.
    const follow = this.controller.onDidChange(() => {
      const entry = last();
      if (mode === "ask" && entry?.role === "assistant" && entry.kind === "answer" && entry.text) {
        waiting.body = new vscode.MarkdownString(entry.text);
        this.refresh(thread);
      }
    });
    try {
      await this.controller.shortcuts.runOn(editor, thread.range ?? new vscode.Range(0, 0, 0, 0), mode, text);
    } finally {
      follow.dispose();
    }
    const added = chat.entries.slice(asked ? chat.entries.indexOf(asked) + 1 : 0);
    const result = [...added].reverse().find((e) => e.role === "assistant");
    if (!result || result.role !== "assistant") {
      waiting.body = t("Nothing came back.");
    } else if (result.kind === "answer") {
      waiting.body = new vscode.MarkdownString(result.text);
    } else if (result.kind === "proposal") {
      const blocks = this.controller.proposals.blocksLeft();
      const files = result.files.length;
      waiting.body = new vscode.MarkdownString(blocks
        ? t("The change is in the file, in colors: keep it with Alt+Y or discard it with Alt+N ({0} change(s) in {1} file(s)). Write here to refine it.", blocks, files)
        : files ? t("Done in {0} file(s). Ctrl+Z undoes it.", files) : t("No changes proposed."));
    } else if (result.kind === "error" || result.kind === "note") {
      waiting.body = result.text;
    } else {
      waiting.body = t("Done: see the Patogramer panel.");
    }
    this.refresh(thread);
  }
}

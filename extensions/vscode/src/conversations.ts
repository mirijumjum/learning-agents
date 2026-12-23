// The conversations: open, rename, delete, search and export.
import * as vscode from "vscode";
import { toMarkdown } from "./core/history";
import { getLanguage, t } from "./core/i18n";
import type { Host } from "./host";

export class Conversations {
  /** A message to scroll to in the panel (after a search). */
  private focusEntry: string | undefined;

  constructor(
    private readonly host: Host,
    /** Withdraws what the current conversation shows in the files. */
    private readonly dropLive: (threadId?: string) => Promise<void>,
  ) {}

  /** The message to scroll to, once. */
  takeFocus(): string | undefined {
    const focus = this.focusEntry;
    this.focusEntry = undefined;
    return focus;
  }

  async newConversation(): Promise<void> {
    await this.dropLive();
    this.host.history.newThread();
    this.host.notify();
  }

  /** Something was answered in a conversation that is not the open one any more: say so, with a way to go there. */
  announceReply(id: string): void {
    const history = this.host.history;
    const thread = history.list.find((th) => th.id === id);
    if (!thread || id === history.current.id) {
      return;
    }
    const open = t("Open the chat");
    void vscode.window.showInformationMessage(t("The answer is in the chat “{0}”.", thread.title || t("(empty)")), open).then((choice) => {
      if (choice === open && history.switchTo(id)) {
        this.host.notify();
      }
    });
  }

  /** Deletes a conversation (the open one by default), with a way back in the notification. */
  async remove(id = this.host.history.current.id): Promise<void> {
    const history = this.host.history;
    if (this.host.isBusy) {
      void vscode.window.showInformationMessage(t("Patogramer is already working: wait or press Cancel."));
      return;
    }
    await this.dropLive(id);
    const deleted = history.remove(id);
    this.host.notify();
    if (deleted?.entries.length) {
      const undo = t("Undo");
      void vscode.window.showInformationMessage(t("Chat “{0}” deleted.", deleted.title || t("(empty)")), undo).then((choice) => {
        if (choice === undo) {
          history.restore(deleted);
          this.host.notify();
        }
      });
    }
  }

  /** Returns true if everything was deleted. */
  async clear(): Promise<boolean> {
    if (this.host.isBusy) {
      void vscode.window.showInformationMessage(t("Patogramer is already working: wait or press Cancel."));
      return false;
    }
    const clear = t("Clear");
    const choice = await vscode.window.showWarningMessage(t("Delete every Patogramer conversation of this workspace?"), { modal: true }, clear);
    if (choice !== clear) {
      return false;
    }
    await this.dropLive();
    this.host.history.clear();
    this.host.notify();
    return true;
  }

  /** Lists the conversations: open one, rename it or delete it. */
  async pick(): Promise<void> {
    const history = this.host.history;
    type Item = vscode.QuickPickItem & { id?: string; clear?: boolean };
    const rename: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("edit"), tooltip: t("Rename") };
    const remove: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("trash"), tooltip: t("Delete") };
    const picker = vscode.window.createQuickPick<Item>();
    picker.title = t("Patogramer conversations");
    picker.placeholder = t("Open a conversation; the buttons rename or delete it");
    picker.matchOnDescription = true;
    const fill = () => {
      picker.items = [
        { label: `$(add) ${t("New conversation")}`, alwaysShow: true },
        ...history.list.map((thread) => ({
          id: thread.id,
          label: `${thread.id === history.current.id ? "$(comment-discussion) " : ""}${thread.title || t("(empty)")}`,
          description: `${t("{0} message(s)", thread.entries.length)} · ${new Date(thread.updated).toLocaleString(getLanguage())}`,
          buttons: [rename, remove],
        })),
        { label: "", kind: vscode.QuickPickItemKind.Separator },
        { label: `$(trash) ${t("Delete every conversation…")}`, clear: true },
      ];
    };
    fill();
    picker.onDidTriggerItemButton(async ({ item, button }) => {
      if (!item.id) {
        return;
      }
      if (button === rename) {
        picker.hide();
        const thread = history.list.find((th) => th.id === item.id);
        const title = await vscode.window.showInputBox({ title: t("Name of the conversation"), value: thread?.title ?? "" });
        if (title !== undefined) {
          history.rename(item.id, title);
          this.host.notify();
        }
      } else {
        await this.remove(item.id);
        fill();
      }
    });
    picker.onDidAccept(async () => {
      const chosen = picker.selectedItems[0];
      picker.hide();
      if (!chosen) {
        return;
      }
      if (chosen.clear) {
        await vscode.commands.executeCommand("devfactory.clearHistory");
      } else if (!chosen.id) {
        await this.newConversation();
      } else {
        history.switchTo(chosen.id);
        this.host.notify();
      }
    });
    picker.onDidHide(() => picker.dispose());
    picker.show();
  }

  /** Searches every conversation; choosing a result opens it at that message. */
  async search(): Promise<void> {
    const history = this.host.history;
    type Item = vscode.QuickPickItem & { thread: string; entry: string };
    const picker = vscode.window.createQuickPick<Item>();
    picker.title = t("Search the Patogramer conversations");
    picker.placeholder = t("Words to look for");
    picker.matchOnDescription = true;
    picker.matchOnDetail = true;
    picker.onDidChangeValue((value) => {
      picker.items = history.search(value).map((match) => ({
        label: match.snippet,
        description: match.thread.title || t("(empty)"),
        detail: new Date(match.entry.time).toLocaleString(getLanguage()),
        thread: match.thread.id,
        entry: match.entry.id,
        alwaysShow: true,
      }));
    });
    picker.onDidAccept(async () => {
      const chosen = picker.selectedItems[0];
      picker.hide();
      if (chosen) {
        history.switchTo(chosen.thread);
        this.focusEntry = chosen.entry;
        this.host.notify();
        await vscode.commands.executeCommand("devfactory.openPanel");
      }
    });
    picker.onDidHide(() => picker.dispose());
    picker.show();
  }

  /** Opens the current conversation as a Markdown document. */
  async export(): Promise<void> {
    const markdown = toMarkdown(this.host.history.current, { you: t("You"), assistant: "Patogramer", untitled: t("Patogramer conversation") });
    const document = await vscode.workspace.openTextDocument({ language: "markdown", content: markdown });
    await vscode.window.showTextDocument(document, { preview: false });
  }
}

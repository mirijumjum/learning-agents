// What the files of each proposal round were before it, to put them back ("Undo this round").
import * as path from "node:path";
import * as vscode from "vscode";
import { t } from "./core/i18n";
import { readCurrent } from "./editorOps";

interface Before {
  root: string;
  path: string;
  /** Undefined: the round created the file. */
  before: string | undefined;
}

export class RoundSnapshots {
  private readonly rounds = new Map<string, Map<string, Before>>();

  /** Keeps a file's content the first time the round changes it. */
  remember(entryId: string | undefined, root: string, relative: string, before: string | undefined): void {
    if (!entryId) {
      return;
    }
    let files = this.rounds.get(entryId);
    if (!files) {
      files = new Map();
      this.rounds.set(entryId, files);
    }
    if (!files.has(relative.toLowerCase())) {
      files.set(relative.toLowerCase(), { root, path: relative, before });
    }
  }

  has(entryId: string): boolean {
    return Boolean(this.rounds.get(entryId)?.size);
  }

  clear(): void {
    this.rounds.clear();
  }

  /**
   * Puts back every file of the round (files it created are deleted). Returns how many, or undefined if
   * there is nothing to undo or the developer said no.
   */
  async undo(entryId: string, ask: boolean): Promise<number | undefined> {
    const files = [...(this.rounds.get(entryId)?.values() ?? [])];
    if (!files.length) {
      return undefined;
    }
    if (ask) {
      const undo = t("Undo the round");
      const choice = await vscode.window.showWarningMessage(
        t("Undo this round? {0} file(s) go back to how they were before it.", files.length),
        { modal: true, detail: files.map((f) => f.path).join("\n") },
        undo,
      );
      if (choice !== undo) {
        return undefined;
      }
    }
    const edit = new vscode.WorkspaceEdit();
    for (const file of files) {
      const uri = vscode.Uri.file(path.join(file.root, file.path));
      const now = await readCurrent(uri);
      if (file.before === undefined) {
        edit.deleteFile(uri, { ignoreIfNotExists: true });
      } else if (now === undefined) {
        edit.createFile(uri, { ignoreIfExists: true });
        edit.insert(uri, new vscode.Position(0, 0), file.before);
      } else {
        const document = await vscode.workspace.openTextDocument(uri);
        edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), file.before);
      }
    }
    if (!(await vscode.workspace.applyEdit(edit))) {
      throw new Error(t("VS Code could not undo the round."));
    }
    this.rounds.delete(entryId);
    return files.length;
  }
}

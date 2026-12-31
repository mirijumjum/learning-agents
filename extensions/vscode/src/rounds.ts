// What the files of each proposal round were before it, to put them back ("Undo this round"), also after closing
// VS Code: they are kept on this computer, with the extension's data.
import * as path from "node:path";
import * as vscode from "vscode";
import { DocumentChange, readBytes, sameBytes } from "./core/documents";
import { t } from "./core/i18n";
import { FileStore } from "./core/savedRuns";
import { mergeChanges } from "./core/workCopy";
import { matchLineEndings, normalize } from "./core/workspace";
import { defaultEol, openDocument, readCurrent, writeDocument } from "./editorOps";

const KEEP = 60;
const KEEP_MS = 30 * 24 * 3600_000;

interface Before {
  root: string;
  path: string;
  /** Undefined: the round created the file. */
  before: string | undefined;
  /** As the round left it. Undefined: it deleted the file. */
  after: string | undefined;
  /** `before` and `after` are bytes, in base64: it is not text. */
  whole?: boolean;
}

interface Undo {
  uri: vscode.Uri;
  file: Before;
  now: string | undefined;
  /** What the file will have. */
  wanted: string | undefined;
  /** Changed after the round: kept if those changes are in other lines, lost if they are in the same ones. */
  later: "none" | "kept" | "lost";
}

export class RoundSnapshots {
  private readonly rounds: FileStore<Before[]>;

  constructor(folder: string) {
    this.rounds = new FileStore(folder, KEEP, KEEP_MS);
  }

  /** Keeps a file's content the first time the round changes it. */
  remember(entryId: string, root: string, relative: string, before: string | undefined, after: string | undefined): void {
    const files = (this.rounds.has(entryId) && this.rounds.load(entryId)) || [];
    const known = files.find((f) => f.path.toLowerCase() === relative.toLowerCase());
    if (known) {
      known.after = after;
    } else {
      files.push({ root, path: relative, before, after });
    }
    this.rounds.save(entryId, files);
  }

  /** The same, for a file that is not text. */
  rememberDocument(entryId: string, root: string, { path: relative, before, after }: DocumentChange): void {
    const files = (this.rounds.has(entryId) && this.rounds.load(entryId)) || [];
    files.push({ root, path: relative, before: before?.toString("base64"), after: after?.toString("base64"), whole: true });
    this.rounds.save(entryId, files);
  }

  has(entryId: string): boolean {
    return this.rounds.has(entryId);
  }

  clear(): void {
    this.rounds.clear();
  }

  /** What undoing a file would do now. */
  private async prepare(file: Before): Promise<Undo> {
    const uri = vscode.Uri.file(path.join(file.root, file.path));
    if (file.whole) {
      const bytes = (text: string | undefined) => (text === undefined ? undefined : Buffer.from(text, "base64"));
      const current = readBytes(uri.fsPath);
      const untouched = sameBytes(current, bytes(file.after)) || sameBytes(current, bytes(file.before));
      return { uri, file, now: undefined, wanted: file.before, later: untouched ? "none" : "lost" };
    }
    const now = await readCurrent(uri);
    const same = (now === undefined) === (file.after === undefined) && normalize(now ?? "") === normalize(file.after ?? "");
    if (same || now === file.before) {
      return { uri, file, now, wanted: file.before, later: "none" };
    }
    const merged = now !== undefined && file.before !== undefined && file.after !== undefined ? await mergeChanges(now, file.after, file.before) : undefined;
    return { uri, file, now, wanted: merged ?? file.before, later: merged === undefined ? "lost" : "kept" };
  }

  /**
   * Puts back every file of the round (files it created are deleted). Returns how many, or undefined if
   * there is nothing to undo or the developer said no.
   */
  async undo(entryId: string, ask: boolean): Promise<number | undefined> {
    const files = await Promise.all((this.rounds.load(entryId) ?? []).map((file) => this.prepare(file)));
    if (!files.length) {
      return undefined;
    }
    if (ask) {
      const notes = { none: "", kept: t(" (your later changes stay)"), lost: t(" (you changed the same lines later: that is LOST)") };
      const undo = t("Undo the round");
      const choice = await vscode.window.showWarningMessage(
        t("Undo this round? {0} file(s) go back to how they were before it.", files.length),
        { modal: true, detail: files.map(({ file, later }) => file.path + notes[later]).join("\n") },
        undo,
      );
      if (choice !== undo) {
        return undefined;
      }
    }
    const edit = new vscode.WorkspaceEdit();
    for (const { uri, file, now, wanted } of files) {
      if (file.whole) {
        writeDocument(uri.fsPath, file.path, wanted === undefined ? undefined : Buffer.from(wanted, "base64"));
      } else if (wanted === undefined) {
        edit.deleteFile(uri, { ignoreIfNotExists: true });
      } else if (now === undefined) {
        edit.createFile(uri, { ignoreIfExists: true });
        edit.insert(uri, new vscode.Position(0, 0), wanted);
      } else {
        const document = await openDocument(uri);
        const all = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
        edit.replace(uri, all, matchLineEndings(wanted, document.getText(), defaultEol()));
      }
    }
    if (!(await vscode.workspace.applyEdit(edit))) {
      throw new Error(t("VS Code could not undo the round."));
    }
    this.rounds.remove(entryId);
    return files.length;
  }
}

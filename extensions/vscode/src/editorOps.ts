import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { isPicture } from "./core/documents";
import { t } from "./core/i18n";
import type { PendingChange } from "./core/proposal";
import { matchLineEndings, readText, samePath, toFull } from "./core/workspace";

/** What VS Code shows for the bytes that are not UTF-8. */
const NOT_READ = "\uFFFD";
const OLD_ENCODING = "windows1252";

/** The text as VS Code has it (unsaved edits included), or the file on disk; undefined if it does not exist. */
export async function readCurrent(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "file" && samePath(d.uri.fsPath, uri.fsPath));
  return open ? textOf(open) : readText(uri.fsPath);
}

/** The text of a document. If VS Code has opened a file of an old encoding as if it were UTF-8, that of the disk. */
function textOf(document: vscode.TextDocument): string {
  const text = document.getText();
  return isMisread(document, text) ? readText(document.uri.fsPath) ?? text : text;
}

const isMisread = (document: vscode.TextDocument, text = document.getText()) => !document.isDirty && text.includes(NOT_READ) && readText(document.uri.fsPath)?.includes(NOT_READ) === false;

/** Opens a file to change it: in its own encoding, so saving it does not spoil it. */
export async function openDocument(uri: vscode.Uri): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(uri);
  if (!isMisread(document)) {
    return document;
  }
  // VS Code 1.100 and later can open it again in another encoding; the ones before ignore it.
  const open = vscode.workspace.openTextDocument as (uri: vscode.Uri, options: { encoding: string }) => Thenable<vscode.TextDocument>;
  const again = await open(uri, { encoding: OLD_ENCODING });
  if (isMisread(again)) {
    throw new Error(t("{0} is saved in the old encoding Windows 1252, and VS Code has opened it as UTF-8. Choose “Reopen with Encoding” in the bar at the bottom, then Windows 1252, and try again.", vscode.workspace.asRelativePath(uri)));
  }
  return again;
}

/** The text of a document without the changes that are shown in it to be decided. */
let withoutProposals = textOf;

export function onReadingDocuments(read: (document: vscode.TextDocument) => string): void {
  withoutProposals = read;
}

/** Like readCurrent, for the models: what is only proposed is not part of the project yet. */
export async function readProject(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "file" && samePath(d.uri.fsPath, uri.fsPath));
  return open ? withoutProposals(open) : readCurrent(uri);
}

/** The open files with changes that are not saved. */
export function unsavedDocuments(): Array<{ uri: vscode.Uri; content: string }> {
  return vscode.workspace.textDocuments.filter((d) => d.isDirty).map((d) => ({ uri: d.uri, content: withoutProposals(d) }));
}

export function defaultEol(): "\n" | "\r\n" {
  const eol = vscode.workspace.getConfiguration("files").get<string>("eol", "auto");
  if (eol === "\n" || eol === "\r\n") {
    return eol;
  }
  return process.platform === "win32" ? "\r\n" : "\n";
}

export async function confirm(message: string, action: string, detail?: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action;
}

/** VS Code writes this file by itself a while after every edit, decided or not. */
export function autoSaves(uri: vscode.Uri): boolean {
  return vscode.workspace.getConfiguration("files", uri).get<string>("autoSave", "off") !== "off";
}

/** Asks before touching a sensitive file (CI, settings, dependencies, secrets). */
export async function confirmSensitive(pending: PendingChange): Promise<boolean> {
  return !pending.sensitive || confirm(
    t("{0} is a sensitive file (CI, settings, dependencies or secrets).", pending.path),
    t("Apply"),
    t("Check the diff before applying: a change here affects the build, the deployment or the credentials."),
  );
}

/**
 * Writes one proposed change into the editor (an undoable edit; deletions go through VS Code's
 * file operations). Asks first when the file changed since the proposal or is sensitive.
 * Returns false if the developer said no.
 */
export async function applyChange(root: string, pending: PendingChange, saveAfter: boolean, show = true): Promise<boolean> {
  const uri = vscode.Uri.file(toFull(root, pending.path));
  const current = await readCurrent(uri);
  if (pending.conflicts(current)) {
    const detail = current === undefined
      ? t("The file no longer exists.")
      : t("You edited it, or another proposal was applied. If you continue, those changes are replaced by the proposal.");
    if (!(await confirm(t("{0} has changed since the proposal was made.", pending.path), t("Apply anyway"), detail))) {
      return false;
    }
  }
  if (!(await confirmSensitive(pending))) {
    return false;
  }

  const edit = new vscode.WorkspaceEdit();
  if (pending.action === "delete") {
    if (current === undefined) {
      return true;
    }
    edit.deleteFile(uri, { ignoreIfNotExists: true });
  } else if (current === undefined) {
    edit.createFile(uri, { ignoreIfExists: false });
    edit.insert(uri, new vscode.Position(0, 0), matchLineEndings(pending.change.content, undefined, defaultEol()));
  } else {
    const document = await openDocument(uri);
    const all = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
    edit.replace(uri, all, matchLineEndings(pending.change.content, document.getText()));
  }
  if (!(await vscode.workspace.applyEdit(edit))) {
    throw new Error(t("VS Code could not apply the change to {0}.", pending.path));
  }
  if (pending.action !== "delete") {
    const document = await openDocument(uri);
    if (saveAfter) {
      await document.save();
    }
    if (show) {
      await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true });
    }
  }
  return true;
}

/** Writes a proposed file that is not text, whole. Asks in the same cases as `applyChange`. */
export async function applyDocument(root: string, pending: PendingChange): Promise<boolean> {
  const { after } = pending.document!;
  const full = toFull(root, pending.path);
  if (pending.documentConflicts(root) && !(await confirm(
    t("{0} has changed since the proposal was made.", pending.path), t("Apply anyway"),
    t("You edited it, or another proposal was applied. If you continue, those changes are replaced by the proposal."),
  ))) {
    return false;
  }
  if (!(await confirmSensitive(pending))) {
    return false;
  }
  writeDocument(full, pending.path, after);
  return true;
}

/** Leaves a file with these bytes; undefined deletes it. */
export function writeDocument(full: string, name: string, bytes: Buffer | undefined): void {
  try {
    if (bytes) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, bytes);
    } else {
      fs.rmSync(full, { force: true });
    }
  } catch (error) {
    if (["EBUSY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw new Error(t("{0} cannot be written: if it is open in another program, close it and try again.", name));
    }
    throw error;
  }
}

/** Opens a file that is not text: pictures here, and the rest with the program the computer has for them. */
export async function openDocumentFile(root: string, pending: PendingChange): Promise<void> {
  let full = toFull(root, pending.path);
  const bytes = pending.document?.after ?? pending.document?.before;
  if (pending.status !== "applied" && bytes) { // a copy to look at: what is saved in it is not in the project. Old ones are deleted with those of the agent
    full = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-view-")), path.basename(pending.path));
    fs.writeFileSync(full, bytes);
  }
  const uri = vscode.Uri.file(full);
  if (isPicture(full)) {
    await vscode.commands.executeCommand("vscode.open", uri, { preview: true, preserveFocus: true });
  } else if (!(await vscode.env.openExternal(uri))) {
    throw new Error(t("{0} could not be opened: this computer may have no program for it.", pending.path));
  }
}

/** Opens a file of the repository at a 1-based line. */
export async function openAtLine(root: string, relative: string, line: number): Promise<void> {
  const uri = vscode.Uri.file(toFull(root, relative));
  const document = await openDocument(uri);
  const target = Math.max(0, Math.min(document.lineCount - 1, line - 1));
  const position = new vscode.Position(target, 0);
  await vscode.window.showTextDocument(document, {
    selection: new vscode.Range(position, position),
    preview: true,
  });
}

/** Serves proposed contents for the diff editor: devfactory-proposal:/<change id>/<path>. */
export class ProposalContentProvider implements vscode.TextDocumentContentProvider {
  static readonly scheme = "devfactory-proposal";
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly lookup: (id: string) => PendingChange | undefined) {}

  provideTextDocumentContent(uri: vscode.Uri): string {
    const [, id] = uri.path.split("/");
    if (id === "empty") {
      return "";
    }
    return this.lookup(id)?.after ?? "";
  }

  uri(id: string, relative: string): vscode.Uri {
    return vscode.Uri.from({ scheme: ProposalContentProvider.scheme, path: `/${id}/${relative}` });
  }

  dispose(): void {
    this.changed.dispose();
  }
}

/** The proposal side by side with the file as it is now. */
export async function showDiff(root: string, pending: PendingChange, provider: ProposalContentProvider, preserveFocus = false): Promise<void> {
  const file = vscode.Uri.file(toFull(root, pending.path));
  const exists = (await readCurrent(file)) !== undefined;
  const left = exists ? file : provider.uri("empty", pending.path);
  const right = pending.action === "delete" ? provider.uri("empty", pending.path) : provider.uri(pending.id, pending.path);
  const title = {
    create: t("{0} (new file proposed by Patogramer)", pending.path),
    modify: t("{0} (change proposed by Patogramer)", pending.path),
    delete: t("{0} (deletion proposed by Patogramer)", pending.path),
  }[pending.action];
  await vscode.commands.executeCommand("vscode.diff", left, right, title, { preview: true, preserveFocus });
}

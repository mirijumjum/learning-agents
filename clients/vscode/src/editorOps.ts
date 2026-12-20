import * as fs from "node:fs";
import * as vscode from "vscode";
import type { PendingChange } from "./core/proposal";
import { matchLineEndings, toFull } from "./core/workspace";

/** The text as VS Code has it (unsaved edits included), or the file on disk; undefined if it does not exist. */
export async function readCurrent(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) {
    return open.getText();
  }
  try {
    return await fs.promises.readFile(uri.fsPath, "utf8");
  } catch {
    return undefined;
  }
}

function defaultEol(): "\n" | "\r\n" {
  const eol = vscode.workspace.getConfiguration("files").get<string>("eol", "auto");
  if (eol === "\n" || eol === "\r\n") {
    return eol;
  }
  return process.platform === "win32" ? "\r\n" : "\n";
}

async function confirm(message: string, action: string, detail?: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action;
}

/**
 * Writes one proposed change into the editor (an undoable edit; deletions go through VS Code's
 * file operations). Asks first when the file changed since the proposal or is sensitive.
 * Returns false if the developer said no.
 */
export async function applyChange(root: string, pending: PendingChange, saveAfter: boolean): Promise<boolean> {
  const uri = vscode.Uri.file(toFull(root, pending.path));
  const current = await readCurrent(uri);
  if (pending.conflicts(current)) {
    const detail = current === undefined
      ? "El archivo ya no existe."
      : "Lo has editado, o se aplicó otra propuesta. Si continúas, esos cambios se sustituyen por los de la propuesta.";
    if (!(await confirm(`${pending.path} ha cambiado desde que se hizo la propuesta.`, "Aplicar de todos modos", detail))) {
      return false;
    }
  }
  if (pending.sensitive && !(await confirm(
    `${pending.path} es un archivo sensible (CI, configuración, dependencias o secretos).`,
    "Aplicar",
    "Revisa el diff antes de aplicar: un cambio aquí afecta a la compilación, al despliegue o a las credenciales.",
  ))) {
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
    const document = await vscode.workspace.openTextDocument(uri);
    const all = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
    edit.replace(uri, all, matchLineEndings(pending.change.content, document.getText()));
  }
  if (!(await vscode.workspace.applyEdit(edit))) {
    throw new Error(`VS Code no pudo aplicar el cambio en ${pending.path}.`);
  }
  if (pending.action !== "delete") {
    const document = await vscode.workspace.openTextDocument(uri);
    if (saveAfter) {
      await document.save();
    }
    await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true });
  }
  return true;
}

/** Opens a file of the repository at a 1-based line. */
export async function openAtLine(root: string, relative: string, line: number): Promise<void> {
  const uri = vscode.Uri.file(toFull(root, relative));
  const document = await vscode.workspace.openTextDocument(uri);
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
export async function showDiff(root: string, pending: PendingChange, provider: ProposalContentProvider): Promise<void> {
  const file = vscode.Uri.file(toFull(root, pending.path));
  const exists = (await readCurrent(file)) !== undefined;
  const left = exists ? file : provider.uri("empty", pending.path);
  const right = pending.action === "delete" ? provider.uri("empty", pending.path) : provider.uri(pending.id, pending.path);
  const label = { create: "nuevo", modify: "cambio", delete: "borrado" }[pending.action];
  await vscode.commands.executeCommand("vscode.diff", left, right, `${pending.path} (${label} propuesto por DevFactory)`, { preview: true });
}

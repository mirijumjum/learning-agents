import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { identifiers, importedFiles } from "./core/context";
import { isTextFile, samePath, toRelative } from "./core/workspace";

const SKIP = /[\\/](node_modules|\.git|bin|obj|out|dist|build|target|\.venv|venv|__pycache__)[\\/]/i;

/**
 * Files the code around the cursor (or the selection) uses: where its names are defined, found by the
 * language's own extension (any language with "Go to Definition"), plus relative imports. Most used first.
 */
export async function relatedFiles(editor: vscode.TextEditor, root: string, max = 4, timeoutMs = 2000): Promise<string[]> {
  const document = editor.document;
  const self = document.uri.fsPath;
  const relativeSelf = toRelative(root, self);
  const scores = new Map<string, number>();
  const add = (full: string, score: number) => {
    if (samePath(full, self) || SKIP.test(full)) {
      return;
    }
    let relative: string;
    try {
      relative = toRelative(root, full);
    } catch {
      return; // outside the repository
    }
    scores.set(relative, (scores.get(relative) ?? 0) + score);
  };

  for (const relative of importedFiles(relativeSelf, document.getText(), (candidate) => fs.existsSync(path.join(root, candidate)))) {
    add(path.join(root, relative), 2);
  }

  const selection = editor.selection;
  const range = selection.isEmpty
    ? new vscode.Range(Math.max(0, selection.active.line - 15), 0, Math.min(document.lineCount - 1, selection.active.line + 15), 0)
    : new vscode.Range(selection.start.line, 0, selection.end.line + 1, 0);
  const startOffset = document.offsetAt(range.start);
  const code = document.getText(range);
  const lookups = identifiers(code, 25).map(async (word) => {
    const index = code.search(new RegExp(`\\b${word}\\b`));
    if (index < 0) {
      return;
    }
    const position = document.positionAt(startOffset + index);
    const found = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>("vscode.executeDefinitionProvider", document.uri, position);
    for (const location of found ?? []) {
      const uri = "targetUri" in location ? location.targetUri : location.uri;
      if (uri.scheme === "file") {
        add(uri.fsPath, 1);
      }
    }
  });
  await Promise.race([Promise.allSettled(lookups), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([relative]) => relative)
    .filter((relative) => isTextFile(path.join(root, relative)))
    .slice(0, max);
}

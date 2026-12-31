// What every part of the integration test shares: the extension, the file it changes and how a step is reported.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DevFactoryExtension } from "../extension";

const STEP_MS = 60_000;
const report: string[] = [];
let describeState: () => unknown = () => "";

type Entry = { id: string; role: string; kind?: string; text?: string; mode?: string; files?: string[]; retry?: boolean; doable?: boolean; rating?: boolean };

export type Suite = Awaited<ReturnType<typeof openSuite>>;

/** Starts the extension with Calc.cs open and its body selected. */
export async function openSuite() {
  const extension = vscode.extensions.getExtension("devfactory-local.devfactory");
  assert.ok(extension, "the extension is loaded");
  const { controller, inlineChat, nextEdits } = (await extension.activate()) as DevFactoryExtension;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const state = () => controller.panelState.view() as any;
  describeState = () => {
    const { prompt, busy, history, proposal, error, status } = state();
    return { proposal, error, status, busy, history: history.slice(-3), prompt };
  };
  const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const calc = vscode.Uri.file(path.join(folder, "src", "Calc.cs"));
  const original = fs.readFileSync(calc.fsPath, "utf8").replace(/\r\n/g, "\n");
  const document = await vscode.workspace.openTextDocument(calc);
  const editor = await vscode.window.showTextDocument(document);
  editor.selection = new vscode.Selection(4, 4, 4, 20);
  await waitFor(() => state().context.active?.path === "src/Calc.cs", "the active file");
  return {
    controller, inlineChat, nextEdits, state, folder, calc, original, document, editor,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inline: (controller as any).proposals.inline,
    entries: () => state().history as Entry[],
    config: () => vscode.workspace.getConfiguration("devfactory"),
  };
}

export async function step(name: string, action: () => Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    // One that waits for ever says so, instead of leaving the window open.
    await Promise.race([action(), new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("it does not end")), STEP_MS)))]);
    report.push(`ok   ${name}`);
  } catch (error) {
    report.push(`FAIL ${name}\n${JSON.stringify(describeState()).slice(-2500)}\n${(error as Error).stack ?? error}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function reportText(): string {
  return report.join("\n") + "\n";
}

export async function waitFor(check: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const lenses = async (uri: vscode.Uri) => (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri)) ?? [];

export const lf = (document: vscode.TextDocument) => document.getText().replace(/\r\n/g, "\n");

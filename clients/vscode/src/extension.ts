import * as vscode from "vscode";
import { Controller, ModeId } from "./controller";
import { ProposalContentProvider } from "./editorOps";
import { PanelView } from "./panelView";

const EXPLAIN = "Explica qué hace este código, paso a paso, y señala posibles problemas.";

export function activate(context: vscode.ExtensionContext): void {
  const controller = new Controller(context);
  const panel = new PanelView(context.extensionUri, controller);

  /** Opens the panel in a mode; `send` runs it at once with `text`. */
  const open = (mode: ModeId, text = "", send = false) => async () => {
    controller.setMode(mode);
    await panel.reveal({ text, send });
  };

  context.subscriptions.push(
    controller,
    panel,
    vscode.window.registerWebviewViewProvider(PanelView.id, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(ProposalContentProvider.scheme, controller.proposals),
    vscode.commands.registerCommand("devfactory.openPanel", () => panel.reveal()),
    vscode.commands.registerCommand("devfactory.ask", open("ask")),
    vscode.commands.registerCommand("devfactory.explain", open("ask", EXPLAIN, true)),
    vscode.commands.registerCommand("devfactory.propose", open("edit")),
    vscode.commands.registerCommand("devfactory.tests", open("tests", "", true)),
    vscode.commands.registerCommand("devfactory.fix", open("fix")),
    vscode.commands.registerCommand("devfactory.refactor", open("refactor")),
    vscode.commands.registerCommand("devfactory.document", open("document", "", true)),
    vscode.commands.registerCommand("devfactory.reviewChanges", open("review", "", true)),
    vscode.commands.registerCommand("devfactory.fullTask", open("job")),
    vscode.commands.registerCommand("devfactory.addFile", async (uri?: vscode.Uri, selected?: vscode.Uri[]) => {
      const uris = selected?.length ? selected : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : undefined;
      await controller.addFiles(uris);
      await panel.reveal();
    }),
    vscode.commands.registerCommand("devfactory.connect", () => controller.connect()),
    vscode.commands.registerCommand("devfactory.signIn", () => controller.signIn()),
    vscode.commands.registerCommand("devfactory.signOut", () => controller.signOut()),
    vscode.commands.registerCommand("devfactory.setApiToken", () => controller.setApiToken()),
  );
}

export function deactivate(): void {}

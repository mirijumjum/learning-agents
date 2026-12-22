import * as fs from "node:fs";
import * as vscode from "vscode";
import { Controller, ModeId } from "./controller";
import { Language, pickLanguage, setLanguage, t } from "./core/i18n";
import { ProposalContentProvider } from "./editorOps";
import { PanelView } from "./panelView";

/** Loads the panel's language: the devfactory.language setting, or VS Code's display language. */
export function loadLanguage(extensionUri: vscode.Uri): { language: Language; bundle: Record<string, string> } {
  const setting = vscode.workspace.getConfiguration("devfactory").get<string>("language", "auto");
  const language = pickLanguage(setting, vscode.env.language);
  let bundle: Record<string, string> = {};
  if (language !== "en") {
    const file = vscode.Uri.joinPath(extensionUri, "l10n", `bundle.l10n.${language}.json`).fsPath;
    try {
      bundle = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>;
    } catch {
      bundle = {}; // no translation: English
    }
  }
  setLanguage(language, bundle);
  return { language, bundle };
}

export function activate(context: vscode.ExtensionContext): void {
  let messages = loadLanguage(context.extensionUri);
  const controller = new Controller(context);
  const panel = new PanelView(context.extensionUri, controller, () => messages);

  /** Opens the panel in a mode; `send` runs it at once with `text`. */
  const open = (mode: ModeId, text: () => string = () => "", send = false) => async () => {
    controller.setMode(mode);
    await panel.reveal({ text: text(), send });
  };

  context.subscriptions.push(
    controller,
    panel,
    vscode.window.registerWebviewViewProvider(PanelView.id, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(ProposalContentProvider.scheme, controller.proposals),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("devfactory.language")) {
        messages = loadLanguage(context.extensionUri);
        panel.sendLanguage();
        controller.notify();
      }
    }),
    vscode.commands.registerCommand("devfactory.openPanel", () => panel.reveal()),
    vscode.commands.registerCommand("devfactory.ask", open("ask")),
    vscode.commands.registerCommand("devfactory.explain", open("ask", () => t("Explain what this code does, step by step, and point out possible problems."), true)),
    vscode.commands.registerCommand("devfactory.propose", open("edit")),
    vscode.commands.registerCommand("devfactory.tests", open("tests", undefined, true)),
    vscode.commands.registerCommand("devfactory.fix", open("fix")),
    vscode.commands.registerCommand("devfactory.refactor", open("refactor")),
    vscode.commands.registerCommand("devfactory.document", open("document", undefined, true)),
    vscode.commands.registerCommand("devfactory.reviewChanges", open("review", undefined, true)),
    vscode.commands.registerCommand("devfactory.fullTask", open("job")),
    vscode.commands.registerCommand("devfactory.addFile", async (uri?: vscode.Uri, selected?: vscode.Uri[]) => {
      const uris = selected?.length ? selected : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : undefined;
      await controller.addFiles(uris);
      await panel.reveal();
    }),
    vscode.commands.registerCommand("devfactory.connect", () => controller.connect()),
    vscode.commands.registerCommand("devfactory.toggleDemo", () => controller.toggleDemo()),
    vscode.commands.registerCommand("devfactory.signIn", () => controller.signIn()),
    vscode.commands.registerCommand("devfactory.signOut", () => controller.signOut()),
    vscode.commands.registerCommand("devfactory.setApiToken", () => controller.setApiToken()),
  );
}

export function deactivate(): void {}

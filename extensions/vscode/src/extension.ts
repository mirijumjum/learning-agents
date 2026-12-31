import * as fs from "node:fs";
import * as vscode from "vscode";
import { DiagnosticActions } from "./codeActions";
import { registerCommands } from "./commands";
import { Completions } from "./completions";
import { Controller } from "./controller";
import { Language, pickLanguage, setLanguage } from "./core/i18n";
import { ProposalContentProvider } from "./editorOps";
import { FunctionButtonsProvider } from "./functionButtons";
import { InlineChat } from "./inlineChat";
import { NextEdits } from "./nextEdits";
import { adoptOldSettings } from "./oldSettings";
import { PanelView } from "./panelView";

/** Loads the panel's language: the patogramer.language setting, or VS Code's display language. */
export function loadLanguage(extensionUri: vscode.Uri): { language: Language; bundle: Record<string, string> } {
  const setting = vscode.workspace.getConfiguration("patogramer").get<string>("language", "auto");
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

/** What activate returns: used by the integration tests only. */
export interface PatogramerExtension {
  controller: Controller;
  inlineChat: InlineChat;
  nextEdits: NextEdits;
}

export async function activate(context: vscode.ExtensionContext): Promise<PatogramerExtension> {
  await adoptOldSettings(context);
  let messages = loadLanguage(context.extensionUri);
  const controller = new Controller(context);
  const panel = new PanelView(context.extensionUri, controller, () => messages);
  controller.isPanelVisible = () => panel.visible;
  const inlineChat = new InlineChat(controller, context.extensionUri);
  const nextEdits = new NextEdits(controller.typing);

  context.subscriptions.push(
    controller,
    new Completions(controller.typing),
    nextEdits,
    new FunctionButtonsProvider(controller, (text) => panel.reveal(text === undefined ? undefined : { text, send: false })),
    panel,
    inlineChat,
    vscode.window.registerWebviewViewProvider(PanelView.id, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(ProposalContentProvider.scheme, controller.proposals.content),
    vscode.languages.registerCodeActionsProvider({ scheme: "file" }, new DiagnosticActions(), { providedCodeActionKinds: DiagnosticActions.kinds }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("patogramer.language")) {
        messages = loadLanguage(context.extensionUri);
        panel.sendLanguage();
        controller.notify();
      }
    }),
    ...registerCommands(controller, panel),
  );
  return { controller, inlineChat, nextEdits };
}

export function deactivate(): void {}

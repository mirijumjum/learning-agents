import * as fs from "node:fs";
import * as vscode from "vscode";
import { DiagnosticActions, DiagnosticRequest } from "./codeActions";
import { Controller, ModeId } from "./controller";
import { Language, pickLanguage, setLanguage } from "./core/i18n";
import { ProposalContentProvider } from "./editorOps";
import { Completions } from "./completions";
import { FunctionButtonsProvider } from "./functionButtons";
import { explainText } from "./host";
import { InlineChat } from "./inlineChat";
import { NextEdits } from "./nextEdits";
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

/** What activate returns: used by the integration tests only. */
export interface DevFactoryExtension {
  controller: Controller;
  inlineChat: InlineChat;
  nextEdits: NextEdits;
}

export function activate(context: vscode.ExtensionContext): DevFactoryExtension {
  let messages = loadLanguage(context.extensionUri);
  const controller = new Controller(context);
  const panel = new PanelView(context.extensionUri, controller, () => messages);
  controller.isPanelVisible = () => panel.visible;
  const inlineChat = new InlineChat(controller, context.extensionUri);

  const nextEdits = new NextEdits(controller.typing);

  /** Opens the panel in a mode; `send` runs it at once with `text`. */
  const open = (mode: ModeId, text: () => string = () => "", send = false) => async () => {
    await controller.setMode(mode);
    await panel.reveal({ text: text(), send });
  };

  context.subscriptions.push(
    controller,
    new Completions(controller.typing),
    nextEdits,
    new FunctionButtonsProvider(controller, (text) => panel.reveal(text === undefined ? undefined : { text, send: false })),
    vscode.commands.registerCommand("devfactory.explainFailure", async () => {
      await panel.reveal();
      await controller.helpWithFailure(false);
    }),
    vscode.commands.registerCommand("devfactory.completionAccepted", () => controller.typing.log.count("accepted")),
    vscode.commands.registerCommand("devfactory.suggestions", async () => {
      await panel.reveal();
      await controller.pages.show("suggestions");
    }),
    vscode.commands.registerCommand("devfactory.toggleCompletions", () => controller.toggleCompletions()),
    vscode.commands.registerCommand("devfactory.handToAgent", async () => {
      await controller.toAgent("");
      await panel.reveal();
    }),
    panel,
    inlineChat,
    vscode.window.registerWebviewViewProvider(PanelView.id, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(ProposalContentProvider.scheme, controller.proposals.content),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("devfactory.language")) {
        messages = loadLanguage(context.extensionUri);
        panel.sendLanguage();
        controller.notify();
      }
    }),
    vscode.commands.registerCommand("devfactory.openPanel", () => panel.reveal()),
    vscode.commands.registerCommand("devfactory.ask", open("ask")),
    vscode.commands.registerCommand("devfactory.explain", open("ask", explainText, true)),
    vscode.commands.registerCommand("devfactory.why", async () => {
      const editor = vscode.window.activeTextEditor;
      await panel.reveal();
      await controller.whyIsThis(editor);
    }),
    // From the editor and its buttons (a file), or from Source Control (the ones selected there).
    vscode.commands.registerCommand("devfactory.resolveConflicts", async (...from: Array<vscode.Uri | vscode.SourceControlResourceState | undefined>) => {
      const uris = from.map((one) => (one instanceof vscode.Uri ? one : one?.resourceUri)).filter((uri) => uri instanceof vscode.Uri && uri.scheme === "file") as vscode.Uri[];
      await panel.reveal();
      await controller.resolveConflicts(uris.map((uri) => uri.fsPath));
    }),
    vscode.commands.registerCommand("devfactory.agent", open("agent")),
    vscode.commands.registerCommand("devfactory.forgetPermissions", () => controller.forgetPermissions()),
    ...(["team", "usage"] as const).map((page) => vscode.commands.registerCommand(`devfactory.${page}`, async () => {
      await panel.reveal();
      await controller.pages.show(page);
    })),
    vscode.commands.registerCommand("devfactory.projectNotes", () => controller.openNotes()),
    vscode.commands.registerCommand("devfactory.propose", open("edit")),
    vscode.commands.registerCommand("devfactory.tests", open("tests", undefined, true)),
    vscode.commands.registerCommand("devfactory.fix", open("fix")),
    vscode.commands.registerCommand("devfactory.refactor", open("refactor")),
    vscode.commands.registerCommand("devfactory.document", open("document", undefined, true)),
    vscode.commands.registerCommand("devfactory.reviewChanges", open("review", undefined, true)),
    vscode.commands.registerCommand("devfactory.fullTask", open("job")),
    vscode.commands.registerCommand("devfactory.addFile", async (uri?: vscode.Uri, selected?: vscode.Uri[]) => {
      const uris = selected?.length ? selected : uri instanceof vscode.Uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : undefined;
      if (uris) {
        await controller.addFiles(uris);
      } else {
        await controller.pickFiles();
      }
      await panel.reveal();
    }),
    vscode.commands.registerCommand("devfactory.pickFiles", async () => {
      await controller.pickFiles();
      await panel.reveal();
    }),
    vscode.commands.registerCommand("devfactory.addOpenFiles", async () => {
      await controller.addOpenFiles();
      await panel.reveal();
    }),
    vscode.commands.registerCommand("devfactory.newConversation", () => controller.newConversation()),
    vscode.languages.registerCodeActionsProvider({ scheme: "file" }, new DiagnosticActions(), { providedCodeActionKinds: DiagnosticActions.kinds }),
    vscode.commands.registerCommand("devfactory.fixDiagnostic", async (request: DiagnosticRequest) => {
      await panel.reveal();
      await controller.fixDiagnostic(request);
    }),
    vscode.commands.registerCommand("devfactory.runCheck", async () => {
      await panel.reveal();
      await controller.runCheck();
    }),
    vscode.commands.registerCommand("devfactory.learnProject", () => controller.learnProject()),
    vscode.commands.registerCommand("devfactory.conversations", () => controller.pickConversation()),
    vscode.commands.registerCommand("devfactory.searchHistory", () => controller.searchHistory()),
    vscode.commands.registerCommand("devfactory.exportConversation", () => controller.exportConversation()),
    vscode.commands.registerCommand("devfactory.commitMessage", () => controller.commitMessage()),
    vscode.commands.registerCommand("devfactory.prDescription", () => controller.prDescription()),
    vscode.commands.registerCommand("devfactory.deleteConversation", () => controller.deleteConversation()),
    vscode.commands.registerCommand("devfactory.clearHistory", () => controller.clearHistory()),
    vscode.commands.registerCommand("devfactory.connect", () => controller.connect()),
    vscode.commands.registerCommand("devfactory.toggleDemo", () => controller.toggleDemo()),
    vscode.commands.registerCommand("devfactory.toggleAutoAccept", () => {
      const current = vscode.workspace.getConfiguration("devfactory").get<string>("proposalMode", "review");
      return controller.setProposalMode(current === "auto" ? "review" : "auto");
    }),
    vscode.commands.registerCommand("devfactory.signIn", () => controller.signIn()),
    vscode.commands.registerCommand("devfactory.signOut", () => controller.signOut()),
    vscode.commands.registerCommand("devfactory.setApiToken", () => controller.setApiToken()),
    vscode.commands.registerCommand("devfactory.diagnose", async () => {
      await vscode.commands.executeCommand("devfactory.openPanel");
      await controller.pages.diagnose();
    }),
  );
  return { controller, inlineChat, nextEdits };
}

export function deactivate(): void {}

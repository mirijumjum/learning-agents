// The commands of the extension (package.json): each one is an action of the controller, most of them with the panel open.
import * as vscode from "vscode";
import type { DiagnosticRequest } from "./codeActions";
import type { Controller } from "./controller";
import { type ModeId, explainText, settings } from "./host";
import type { PanelView } from "./panelView";

// VS Code passes to each command whatever fits where it was used: a file, some lines, nothing...
type Action = (...args: any[]) => unknown;

export function registerCommands(controller: Controller, panel: PanelView): vscode.Disposable[] {
  const commands = { ...panelCommands(controller, panel), ...modeCommands(controller, panel), ...directCommands(controller) };
  return Object.entries(commands).map(([name, action]) => vscode.commands.registerCommand(`devfactory.${name}`, action));
}

/** Open the panel in a mode. Those that need nothing more are sent at once. */
function modeCommands(controller: Controller, panel: PanelView): Record<string, Action> {
  const open = (mode: ModeId, text: () => string = () => "", send = false) => async () => {
    await controller.tabs.setMode(mode);
    await panel.reveal({ text: text(), send });
  };
  return {
    ask: open("ask"),
    explain: open("ask", explainText, true),
    agent: open("agent"),
    propose: open("edit"),
    tests: open("tests", undefined, true),
    fix: open("fix"),
    refactor: open("refactor"),
    document: open("document", undefined, true),
    reviewChanges: open("review", undefined, true),
  };
}

/** Do something that is seen in the panel, so it is opened too. */
function panelCommands(controller: Controller, panel: PanelView): Record<string, Action> {
  const { context, pages, shortcuts } = controller;
  const page = (id: string) => async () => {
    await panel.reveal();
    await pages.show(id);
  };
  return {
    openPanel: () => panel.reveal(),
    suggestions: page("suggestions"),
    team: page("team"),
    usage: page("usage"),
    connection: page("connection"),
    diagnose: async () => {
      await panel.reveal();
      await pages.diagnose();
    },
    explainFailure: async () => {
      await panel.reveal();
      await shortcuts.helpWithFailure(false);
    },
    handToAgent: async () => {
      await controller.messenger.toAgent("");
      await panel.reveal();
    },
    why: async () => {
      const editor = vscode.window.activeTextEditor; // before the panel takes the focus
      await panel.reveal();
      await shortcuts.whyIsThis(editor);
    },
    // From the editor and its buttons (a file), or from Source Control (the ones selected there).
    resolveConflicts: async (...from: Array<vscode.Uri | vscode.SourceControlResourceState | undefined>) => {
      const uris = from.map((one) => (one instanceof vscode.Uri ? one : one?.resourceUri)).filter((uri) => uri instanceof vscode.Uri && uri.scheme === "file") as vscode.Uri[];
      await panel.reveal();
      await shortcuts.resolveConflicts(uris.map((uri) => uri.fsPath));
    },
    fixDiagnostic: async (request: DiagnosticRequest) => {
      await panel.reveal();
      await shortcuts.fixDiagnostic(request);
    },
    runCheck: async () => {
      await panel.reveal();
      await controller.runCheck();
    },
    addFile: async (uri?: vscode.Uri, selected?: vscode.Uri[]) => {
      const active = vscode.window.activeTextEditor?.document.uri;
      const uris = selected?.length ? selected : uri instanceof vscode.Uri ? [uri] : active && [active];
      await (uris ? context.addFiles(uris) : context.pickFiles());
      await panel.reveal();
    },
    pickFiles: async () => {
      await context.pickFiles();
      await panel.reveal();
    },
    addOpenFiles: async () => {
      await context.addOpenFiles();
      await panel.reveal();
    },
  };
}

/** Do their thing wherever the developer is. */
function directCommands(controller: Controller): Record<string, Action> {
  const { connection, conversations, git, preferences, typing } = controller;
  return {
    completionAccepted: () => typing.log.count("accepted"),
    forgetPermissions: () => controller.forgetPermissions(),
    projectNotes: () => controller.openNotes(),
    learnProject: () => controller.learnProject(),
    newConversation: () => conversations.newConversation(),
    conversations: () => conversations.pick(),
    searchHistory: () => conversations.search(),
    exportConversation: () => conversations.export(),
    deleteConversation: () => conversations.remove(),
    clearHistory: () => controller.clearHistory(),
    commitMessage: () => git.commitMessage(),
    prDescription: () => git.prDescription(),
    connect: () => connection.connect(),
    signIn: () => connection.signIn(),
    signOut: () => connection.signOut(),
    setApiToken: () => connection.setApiToken(),
    toggleDemo: () => connection.setDemo(!settings().demo),
    toggleAutoAccept: () => preferences.setProposalMode(settings().proposalMode === "auto" ? "review" : "auto"),
  };
}

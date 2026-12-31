// What the panel changes of the settings, and what it says of each change.
import * as vscode from "vscode";
import type { Controller } from "./controller";
import { isLevel, LEVELS } from "./core/effort";
import { t } from "./core/i18n";
import { autonomy, proposalMode } from "./host";

/** The developer knows what the agent does when it does not ask. */
const UNATTENDED_KEY = "patogramer.unattendedAgreed";

/** What the panel can change with `set`, and what it is. */
const PANEL_SETTINGS: Record<string, string> = {
  agentReview: "boolean",
  agentTestFirst: "boolean",
  agentHelpers: "boolean",
  agentMixModels: "boolean",
  agentModel: "string",
  agentMaxTokens: "number",
  completions: "boolean",
  completionsContext: "boolean",
  nextEdits: "boolean",
  model: "string",
};

/** The settings that are changed from the panel. */
export class Preferences {
  constructor(private readonly controller: Controller) {}

  /** The developer decides every block in the file ("review"), they are accepted at once ("auto"), or only the diff. */
  async setProposalMode(mode: string): Promise<void> {
    await vscode.workspace.getConfiguration("patogramer").update("proposalMode", proposalMode(mode), vscode.ConfigurationTarget.Global);
    this.controller.tasks.say(proposalMode(mode) === "auto"
      ? t("The changes are written at once (Ctrl+Z undoes them). Sensitive files wait for you.")
      : proposalMode(mode) === "review" ? t("You decide on every change, in the file.") : t("Changes will only be shown as a diff."));
    this.controller.notify();
  }

  /** Whether the agent asks for permission for each thing, or works without asking. */
  async setAgentPermissions(value: string): Promise<void> {
    if (autonomy(value) === "auto" && !this.controller.extension.globalState.get<boolean>(UNATTENDED_KEY)) {
      const yes = t("Work without asking");
      const detail = t("The agent will change files, run commands and use your MCP servers by itself, and write the result into your files if the project's check passes.\n\nIt works in a separate copy, and commands that look risky (publishing, deleting outside the copy, downloading...) are refused. But that is a help, not a wall: a command runs with your user and can do what you can. Use it only with projects and models you trust.");
      if ((await vscode.window.showWarningMessage(t("Let the agent work without asking you?"), { modal: true, detail }, yes)) !== yes) {
        this.controller.notify(); // the panel goes back to what it was
        return;
      }
      await this.controller.extension.globalState.update(UNATTENDED_KEY, true);
    }
    await vscode.workspace.getConfiguration("patogramer").update("agentPermissions", autonomy(value), vscode.ConfigurationTarget.Global);
    this.controller.tasks.say(autonomy(value) === "auto"
      ? t("Without asking: the agent works on its own and writes the result if the check passes. Sensitive files wait for you.")
      : t("Asking: the agent needs your yes for each change and command, and you decide on the result."));
    this.controller.notify();
  }

  /** Whether the agent shows its plan and waits before changing anything. */
  async setAgentPlan(on: boolean): Promise<void> {
    await vscode.workspace.getConfiguration("patogramer").update("agentPlan", on, vscode.ConfigurationTarget.Global);
    this.controller.tasks.say(on ? t("The agent shows you its plan before it changes anything.") : t("The agent starts without showing you its plan."));
    this.controller.notify();
  }

  /** The other settings that the panel can change. */
  async set(name: string, value: unknown): Promise<void> {
    const kind = PANEL_SETTINGS[name];
    if (kind && typeof value === kind) {
      await vscode.workspace.getConfiguration("patogramer").update(name, value, vscode.ConfigurationTarget.Global);
      void this.controller.queue.next();
      this.controller.notify();
    }
  }

  /** How much the agent puts into its tasks: a value for each of its settings. */
  async setAgentLevel(level: string): Promise<void> {
    if (!isLevel(level)) {
      return;
    }
    const config = vscode.workspace.getConfiguration("patogramer");
    for (const [name, value] of Object.entries(LEVELS[level])) {
      await config.update(name, value, vscode.ConfigurationTarget.Global);
    }
    this.controller.notify();
  }

  /** No suggestions while typing for an hour, or again now. */
  pauseSuggestions(on: boolean): void {
    this.controller.typing.pause(on);
    this.controller.notify();
  }

  /** Whether to suggest code while typing in a language. */
  async suggestIn(language: string, on: boolean): Promise<void> {
    if (language) {
      await this.controller.typing.useLanguage(language, on);
      this.controller.notify();
    }
  }
}

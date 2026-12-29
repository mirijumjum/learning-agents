// What the parts of the panel need from the controller, so each part can live in its own module.
import * as vscode from "vscode";
import type { ChatHistory, Entry, NewEntry } from "./core/history";
import { functionButtons } from "./core/functions";
import { t } from "./core/i18n";
import type { McpSettings } from "./core/mcp";
import type { Container } from "./core/container";
import type { ModelTier } from "./core/models";
import type { Autonomy } from "./core/permissions";
import type { DevFactoryApi } from "./core/serverClient";

export type ModeId = "ask" | "agent" | "edit" | "tests" | "fix" | "refactor" | "document" | "review" | "job";

export interface Mode {
  id: ModeId;
  kind?: string;
  /** Can be sent with an empty text box. */
  optional?: boolean;
}

export const MODES: Mode[] = [
  { id: "ask" },
  { id: "agent" },
  { id: "edit", kind: "edit" },
  { id: "tests", kind: "tests", optional: true },
  { id: "fix", kind: "fix" },
  { id: "refactor", kind: "refactor", optional: true },
  { id: "document", kind: "document", optional: true },
  { id: "review", optional: true },
  { id: "job" },
];

export function modeText(id: ModeId): { label: string; placeholder: string; working: string } {
  switch (id) {
    case "ask":
      return { label: t("Ask"), placeholder: t("What do you want to know about this code?"), working: t("Thinking about the answer…") };
    case "agent":
      return { label: t("Agent"), placeholder: t("Describe the task: it does it, tries it and fixes it…"), working: t("Working on the task…") };
    case "edit":
      return { label: t("Edit"), placeholder: t("Describe the change you want…"), working: t("Preparing the proposal…") };
    case "tests":
      return { label: t("Tests"), placeholder: t("(Optional) which cases to test…"), working: t("Writing the tests…") };
    case "fix":
      return { label: t("Fix"), placeholder: t("Describe the bug or paste the error…"), working: t("Looking for the fix…") };
    case "refactor":
      return { label: t("Refactor"), placeholder: t("(Optional) what to improve…"), working: t("Preparing the refactoring…") };
    case "document":
      return { label: t("Document"), placeholder: t("(Optional) what to document…"), working: t("Writing the documentation…") };
    case "review":
      return { label: t("Review changes"), placeholder: t("(Optional) what to look at…"), working: t("Reviewing the changes…") };
    case "job":
      return { label: t("Full task"), placeholder: t("Describe the full task (it runs on the server)…"), working: t("Sending the task…") };
  }
}

/** The tab of a mode: these work on their own, on this computer or on the server. */
export const AGENT_MODES: readonly ModeId[] = ["agent", "job"];
/** Changes that are asked for with a button, for one message. The next one is an ordinary change. */
export const QUICK_MODES: readonly ModeId[] = ["tests", "fix", "refactor", "document"];

/** What "Explain" asks, from the menu or the welcome. */
export function explainText(): string {
  return t("Explain what this code does, step by step, and point out possible problems.");
}

export type ProposalMode = "review" | "auto" | "diff";

export function proposalMode(value: string | undefined): ProposalMode {
  return value === "auto" || value === "diff" ? value : "review";
}

/** The agent asks for permission unless it was told not to. */
export function autonomy(value: string | undefined): Autonomy {
  return value === "auto" ? "auto" : "ask";
}

/** What to offer when a command fails in the terminal: buttons in the panel, a notice too, or nothing. */
export type FailureHelp = "panel" | "notice" | "off";

export function failureHelp(value: string | undefined): FailureHelp {
  return value === "notice" || value === "off" ? value : "panel";
}

const tier = (value: string | undefined): ModelTier => (value === "fast" ? "fast" : "strong");

/** Without an image, the commands of the agent run in this computer. */
function container(image: string, network: boolean): Container | undefined {
  return image.trim() ? { image: image.trim(), network } : undefined;
}

/** The extension's settings, read fresh every time (they can change at any moment). */
export function settings() {
  const config = vscode.workspace.getConfiguration("devfactory");
  return {
    serverUrl: config.get<string>("serverUrl", "http://localhost:8080"),
    demo: config.get<boolean>("demoMode", false),
    remember: config.get<boolean>("rememberSignIn", true),
    languages: config.get<string>("languages", "en").split(/[\s,;]+/).filter(Boolean),
    saveAfterApply: config.get<boolean>("saveAfterApply", false),
    proposalMode: proposalMode(config.get<string>("proposalMode", "review")),
    sendProblems: config.get<boolean>("sendProblems", true),
    hideSecrets: config.get<boolean>("hideSecrets", true),
    checkCommand: config.get<string>("checkCommand", "").trim(),
    agentPermissions: autonomy(config.get<string>("agentPermissions")),
    agentPlan: config.get<boolean>("agentPlan", true),
    agentReview: config.get<boolean>("agentReview", true),
    agentTestFirst: config.get<boolean>("agentTestFirst", true),
    agentRelatedTests: config.get<boolean>("agentRelatedTests", true),
    agentContainer: container(config.get<string>("agentContainer", ""), config.get<boolean>("agentContainerNetwork", false)),
    agentHelpers: config.get<boolean>("agentHelpers", false),
    agentMixModels: config.get<boolean>("agentMixModels", true),
    agentModel: tier(config.get<string>("agentModel")),
    agentsAtOnce: Math.min(4, Math.max(1, config.get<number>("agentsAtOnce", 1))),
    model: tier(config.get<string>("model")),
    firstSteps: config.get<boolean>("firstSteps", true),
    functionButtons: functionButtons(config.get<string>("functionButtons")),
    systemNotices: config.get<boolean>("systemNotices", true),
    failureHelp: failureHelp(config.get<string>("failureHelp")),
    completions: config.get<boolean>("completions", false),
    completionsContext: config.get<boolean>("completionsContext", true),
    completionsOffFor: config.get<string[]>("completionsOffFor", []),
    nextEdits: config.get<boolean>("nextEdits", true),
    riskFirst: config.get<boolean>("riskFirst", true),
    learnCorrections: config.get<boolean>("learnCorrections", true),
    agentMaxRounds: Math.max(1, config.get<number>("agentMaxRounds", 60)),
    agentMaxTokens: Math.max(1000, config.get<number>("agentMaxTokens", 2_000_000)),
    mcpServers: config.get<Record<string, McpSettings>>("mcpServers", {}),
    checkAfterApply: config.get<boolean>("checkAfterApply", false),
  };
}

export function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/** Something the developer has to answer in the chat before the work goes on. */
export interface Prompt {
  kind: "permission" | "question" | "plan";
  title: string;
  reason?: string;
  /** The command or the change, exactly. */
  detail?: string;
  diff?: boolean;
  warning?: string;
  options: Array<{ value: string; label: string }>;
  /** Of a plan: its steps, that the developer can change. */
  steps?: string[];
  /** They can also write something. */
  input: boolean;
}

export interface PromptReply {
  value: string;
  text: string;
}

/** Something running for a chat, whatever chat is open meanwhile. */
export interface Task {
  readonly thread: string;
  readonly signal: AbortSignal;
  /** Adds a message to its chat. */
  reply(entry: NewEntry): Entry;
  /** The line under the message box, in its chat. */
  say(status: string): void;
  /** What it is doing now. */
  working(label: string): void;
  /** Tokens it has used, for the total of the chat. */
  spent(tokens: number): void;
  /** Says in the chat what went wrong. */
  failed(error: unknown): void;
  /** Asks in the chat and waits for the answer. Cancelling the task cancels it. */
  prompt(prompt: Prompt): Promise<PromptReply>;
}

/** The controller, as the parts see it. */
export interface Host {
  readonly history: ChatHistory;
  readonly isDemo: boolean;
  /** Something is running in the open chat (an answer, a proposal, a check). */
  readonly isBusy: boolean;
  /**
   * Runs an action with the panel's "working" state, a Cancel button and errors shown in the chat.
   * It belongs to `thread` (the open conversation by default), even if another is opened meanwhile.
   */
  withBusy(label: string, action: (signal: AbortSignal, task: Task) => Promise<void>, thread?: string): Promise<void>;
  ensureConnected(): Promise<DevFactoryApi>;
  /** Redraws the panel. */
  notify(): void;
  /** The same in a moment, for what changes many times a second. */
  notifySoon(): void;
  /** The line under the message box. */
  say(status: string): void;
  /** An error under the message box. */
  fail(error: string): void;
}

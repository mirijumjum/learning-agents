// The JSON contract of the Patolink server (snake_case on the wire), as in extensions/visual-studio Models.cs.

import type { DocumentChange } from "./documents";
import type { ExternalTool } from "./mcp";

/** How to sign in with the company account (OpenID Connect). */
export interface SignInInfo {
  issuer: string;
  authorize_url: string;
  token_url: string;
  client_id: string;
  scopes: string;
  redirect_uri: string;
  /** To sign in with a code (RFC 8628), if the company offers it and the server says so. */
  device_url?: string;
}

export interface ServerInfo {
  name: string;
  version: string;
  /** Which models answer: "demo", "local" or "palantir". */
  mode: string;
  /** How to identify yourself: "company" (sign-in), "token" (API token) or "none". */
  auth: string;
  enabled: boolean;
  kinds: string[];
  languages?: string[];
  /** Present when developers sign in with their company account. */
  sign_in?: SignInInfo;
  /** Optional abilities, such as "ask_stream" (answers sent as they are written). */
  features?: string[];
  /** Characters of code to send at a time for the project guide (servers with "project_guide"). */
  guide_chars?: number;
  /** Characters the results of the tools may add up to in a message (servers with "tools"). */
  tool_chars?: number;
  /** The MCP servers the company allows: the beginning of a command or an address, or "*" (servers with "agent"). */
  mcp_allowed?: string[];
  /** Of a local model: "ok", "down", "missing" (its server does not have it) or "" (not known). */
  model_state?: string;
}

/** The local model of a server of this computer (servers with "model_settings"). */
export interface ModelSettings {
  mode: string;
  url: string;
  strong: string;
  fast: string;
  state: string;
  /** Those its model server has. */
  models: string[];
  /** The tokens it takes, or 0 if it is not known. */
  context: number;
  max_output_tokens: number;
}

/** The tokens somebody may use in a month, and those already used. */
interface Allowance {
  tokens: number;
  used: number;
}

/** The versions of the extensions that came with the server, and what is new in them by language. */
export interface Releases {
  vscode?: { version: string; notes: Record<string, string[]> };
  /** Where the company has them to download; may be empty. */
  url?: string;
}

/** The models of a server with "model_choice": the powerful one and the quick one. */
export type ModelTier = "strong" | "fast";

export interface WhoAmI {
  user: string;
  /** Not there without a limit, or in old servers. */
  allowance?: Allowance | null;
  /** May see what everybody uses, and change what others wrote for the team. */
  manager?: boolean;
  auth: string;
  mode: string;
  models: Record<string, string>;
  extensions?: Releases;
}

export interface SourceFile {
  path: string;
  content: string;
}

export interface Selection {
  path: string;
  text: string;
  start_line: number;
  end_line: number;
}

export interface Round {
  instruction: string;
  summary: string;
}

/** Something the model wants to look at in the project (see toolbox.ts). */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** What the model asked for once, and what was found. */
export interface ToolStep {
  text: string;
  calls: ToolCall[];
  /** `image`: a screenshot, a JPEG in base64 (servers with "screenshots"). */
  results: Array<{ id: string; text: string; image?: string }>;
}

/** The tools a request offers, and what was done with them so far (servers with "tools"). */
export interface ToolUse {
  tools?: string[];
  steps?: ToolStep[];
  /** No more calls: it has to answer now. */
  last?: boolean;
  /** Files it read whole, so it may change them. */
  opened?: SourceFile[];
}

/** What every request to a model may say about itself. */
export interface About {
  /** The name of the project, for the rules of the team that are only for it. */
  project?: string;
  /** What it is for, when the request does not tell: "commit", "pr" or "helper". The server counts it as that. */
  activity?: string;
  /** The model that answers, if the developer chose one (servers with "model_choice"). */
  model?: ModelTier;
}

/** What somebody thinks of an answer: it is only counted, by kind of work (servers with "feedback"). */
export interface Rating {
  /** What was asked for: "ask", "agent", "review"... */
  kind: string;
  /** Null takes back what they said. */
  good: boolean | null;
  /** What they had said until now. */
  before: boolean | null;
}

export interface AskRequest extends ToolUse, About {
  question: string;
  files: SourceFile[];
  selection?: Selection;
  /** Notes about the whole project (see projectGuide.ts). */
  guide?: string;
}

/** One turn of the agent mode: the task, and the tools that only the agent has (servers with "agent"). */
export interface AgentRequest extends AskRequest {
  /** The system, the shell and how the project is checked. */
  environment: string;
  /** Tools of the developer's MCP servers. */
  external: ExternalTool[];
}

/** Asks to sum up the first steps of a task, that no longer fit (servers with "agent_summary"). */
export interface SummaryRequest extends About {
  question: string;
  steps: ToolStep[];
}

export interface Summary {
  text: string;
  tokens: number;
}

export interface AskResponse {
  answer: string;
  tokens: number;
  /** Instead of an answer: what the model wants to look at first. */
  calls?: ToolCall[];
}

export type ChangeAction = "create" | "modify" | "delete";

export interface Change {
  path: string;
  action: ChangeAction;
  content: string;
  diff: string;
}

export interface ProposeRequest extends ToolUse, About {
  instruction: string;
  kind: string;
  files: SourceFile[];
  selection?: Selection;
  history: Round[];
  guide?: string;
}

export interface Proposal {
  summary: string;
  changes: Change[];
  /** What the agent leaves that is not text. The server never sends any. */
  documents?: DocumentChange[];
  tokens: number;
  /** Instead of a proposal: what the model wants to look at first. */
  calls?: ToolCall[];
}

export interface ReviewRequest extends About {
  diff: string;
  request: string;
  files: SourceFile[];
}

export interface Finding {
  path: string;
  line: number;
  severity: string;
  message: string;
}

export interface Review {
  summary: string;
  findings: Finding[];
  tokens: number;
}

/** Asks for one part of the project guide: the notes of some files, or the page about the whole project. */
export interface GuideRequest {
  part: "area" | "overview";
  name: string;
  files: SourceFile[];
}

export interface GuidePart {
  text: string;
  tokens: number;
}

/** A rule or a command of the team. */
export interface TeamItem {
  kind: "rule" | "command";
  name: string;
  text: string;
  /** Only for this project; empty for all of them. */
  project: string;
  /** Of a command: the mode it runs in. */
  mode: string;
  author: string;
  updated: string;
  /** This developer may change it. */
  editable: boolean;
}

interface Usage {
  messages: number;
  tokens: number;
  /** What it was used for, the most used first. */
  kinds: Array<{ kind: string; messages: number; tokens: number }>;
  days: Array<{ day: string; tokens: number }>;
}

/** The tokens used between two days. */
/** A week next to the one before, for the managers (servers with "summary"). */
export interface WeekSummary {
  from: string;
  to: string;
  messages: number;
  tokens: number;
  people: number;
  kinds: Usage["kinds"];
  before: { messages: number; tokens: number; people: number };
  ratings: NonNullable<UsageReport["ratings"]>;
  /** Who has used most of their limit of this month. */
  near: Array<{ user: string } & Allowance>;
}

interface Ended {
  ok: number;
  failed: number;
}

/** How the server is doing since it started, for the managers (servers with "status"). */
export interface ServerStatus {
  since: string;
  /** Right now: being answered, waiting for a turn, and full tasks in the queue. */
  running: number;
  waiting: number;
  jobs: number;
  /** Seconds on average; `waited`, of them, waiting for a turn. */
  kinds: Array<{ kind: string; seconds: number; waited: number } & Ended>;
  /** `reserve`: how many times the reserve model answered instead of it. */
  models: Array<{ model: string; seconds: number; reserve: number } & Ended>;
  /** The last 24 hours, the oldest first. */
  hours: Array<{ hour: string } & Ended>;
}

export interface UsageReport extends Usage {
  from: string;
  to: string;
  /** One's own limit. */
  allowance?: Allowance | null;
  /** The limit of whoever has none of their own (null: none), and of those who have (0: no limit). For the managers. */
  limit?: number | null;
  limits?: Array<{ user: string } & Allowance>;
  /** How the answers were rated, by kind of work. For the managers. */
  ratings?: Array<{ kind: string; good: number; bad: number }>;
  /** Each person, for the managers. */
  users?: Array<Usage & { user: string; last: string }>;
}

/** Asks for the text at the cursor (servers with "complete"). */
export interface CompleteRequest {
  path: string;
  before: string;
  after: string;
  /** Code of other files that may help, and what the developer has just changed. Older servers ignore them. */
  context?: Snippet[];
  edits?: RecentEdit[];
}

export interface Snippet {
  path: string;
  text: string;
}

export interface RecentEdit {
  path: string;
  before: string;
  after: string;
}

/** Asks what else to change after some edits (servers with "next_edit"). `line` is that of the cursor, from 0. */
export interface NextEditRequest {
  path: string;
  text: string;
  line: number;
  edits: RecentEdit[];
}

/** Lines [line, line + old.length) become `new`. Without `old` there is nothing to suggest. */
export interface NextEdit {
  line: number;
  old: string[] | null;
  new: string[] | null;
  tokens: number;
}

export interface Completion {
  text: string;
  tokens: number;
}

export const KINDS = ["edit", "tests", "fix", "refactor", "document"] as const;

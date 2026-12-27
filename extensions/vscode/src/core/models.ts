// The JSON contract of the DevFactory server (snake_case on the wire), as in extensions/visual-studio Models.cs.

import type { ExternalTool } from "./mcp";

/** How to sign in with the company account (OpenID Connect). */
export interface SignInInfo {
  issuer: string;
  authorize_url: string;
  token_url: string;
  client_id: string;
  scopes: string;
  redirect_uri: string;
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
}

export interface WhoAmI {
  user: string;
  auth: string;
  mode: string;
  models: Record<string, string>;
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
  results: Array<{ id: string; text: string }>;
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

export interface AskRequest extends ToolUse {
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

export interface ProposeRequest extends ToolUse {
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
  tokens: number;
  /** Instead of a proposal: what the model wants to look at first. */
  calls?: ToolCall[];
}

export interface ReviewRequest {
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

export interface JobRequest {
  prompt: string;
  languages?: string[];
}

export interface JobSummary {
  id: string;
  status: string;
  created?: string;
  finished?: string | null;
  prompt?: string;
  error?: string | null;
}

export interface Job extends JobSummary {
  started?: string | null;
  progress: string[];
  result?: { status?: string } & Record<string, unknown>;
}

export const KINDS = ["edit", "tests", "fix", "refactor", "document"] as const;
export type Kind = (typeof KINDS)[number];

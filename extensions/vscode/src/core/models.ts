// The JSON contract of the DevFactory server (snake_case on the wire), as in extensions/visual-studio Models.cs.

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

export interface AskRequest {
  question: string;
  files: SourceFile[];
  selection?: Selection;
}

export interface AskResponse {
  answer: string;
  tokens: number;
}

export type ChangeAction = "create" | "modify" | "delete";

export interface Change {
  path: string;
  action: ChangeAction;
  content: string;
  diff: string;
}

export interface ProposeRequest {
  instruction: string;
  kind: string;
  files: SourceFile[];
  selection?: Selection;
  history: Round[];
}

export interface Proposal {
  summary: string;
  changes: Change[];
  tokens: number;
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

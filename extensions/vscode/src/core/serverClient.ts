import { t } from "./i18n";
import type {
  About, AgentRequest, AskRequest, AskResponse, CompleteRequest, Completion, NextEdit, NextEditRequest, GuidePart, GuideRequest, Job, JobRequest, JobSummary, ModelTier, Proposal, ProposeRequest, Rating, Review, ReviewRequest, ServerInfo, Summary, SummaryRequest, TeamItem, ToolCall, UsageReport, WeekSummary, WhoAmI,
} from "./models";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The server asked for a (new) company sign-in. */
    readonly needsSignIn = false,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class CancelledError extends Error {
  constructor() {
    super(t("Cancelled."));
    this.name = "CancelledError";
  }
}

/** What the panel needs from Patogramer: the real server (ServerClient) or the demo (DemoClient). */
export interface DevFactoryApi {
  readonly baseUrl: string;
  info(signal?: AbortSignal): Promise<ServerInfo>;
  whoami(signal?: AbortSignal): Promise<WhoAmI>;
  ask(request: AskRequest, signal?: AbortSignal): Promise<AskResponse>;
  /** Like ask, calling `onText` with each piece of the answer as it arrives (servers with "ask_stream"). */
  askStream(request: AskRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse>;
  /** One turn of the agent mode: what it says, or what it wants to do (servers with "agent"). */
  agentStream(request: AgentRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse>;
  summarize(request: SummaryRequest, signal?: AbortSignal): Promise<Summary>;
  propose(request: ProposeRequest, signal?: AbortSignal): Promise<Proposal>;
  review(request: ReviewRequest, signal?: AbortSignal): Promise<Review>;
  /** Writes a part of the project guide (servers with "project_guide"). */
  writeGuide(request: GuideRequest, signal?: AbortSignal): Promise<GuidePart>;
  /** The tokens used between two days (2026-01-31): one's own, or everybody's for the managers (servers with "usage"). */
  usage(from: string, to: string, everybody: boolean, signal?: AbortSignal): Promise<UsageReport>;
  /** The week that ends on a day, for the managers (servers with "summary"). */
  weekSummary(to: string): Promise<WeekSummary>;
  /** The tokens a month of somebody, or of everybody without `user` (servers with "limits"). Null takes the limit away. */
  setLimit(user: string | undefined, tokens: number | null): Promise<unknown>;
  /** Says whether an answer was good (servers with "feedback"). */
  rate(rating: Rating): Promise<unknown>;
  /** What goes at the cursor (servers with "complete"). */
  complete(request: CompleteRequest, signal?: AbortSignal): Promise<Completion>;
  /** What else to change after some edits (servers with "next_edit"). */
  nextEdit(request: NextEditRequest, signal?: AbortSignal): Promise<NextEdit>;
  /** The rules and commands of the team (servers with "team"). */
  team(signal?: AbortSignal): Promise<{ items: TeamItem[] }>;
  /** Adds one (`isNew`: there must be none with that name) or changes it. */
  saveTeamItem(item: Pick<TeamItem, "kind" | "name" | "text" | "project" | "mode">, isNew: boolean): Promise<unknown>;
  deleteTeamItem(kind: string, name: string): Promise<unknown>;
  createJob(request: JobRequest, signal?: AbortSignal): Promise<JobSummary>;
  listJobs(signal?: AbortSignal): Promise<{ jobs: JobSummary[] }>;
  getJob(id: string, signal?: AbortSignal): Promise<Job>;
  cancelJob(id: string, signal?: AbortSignal): Promise<JobSummary>;
  downloadArtifacts(id: string, signal?: AbortSignal): Promise<Uint8Array>;
}

/**
 * Gives the bearer token for the server: the developer's company sign-in, the API token
 * or nothing. `forceRefresh` is true after the server rejected the last one.
 */
export type TokenProvider = (forceRefresh: boolean) => Promise<string | undefined>;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function isLoopback(url: URL): boolean {
  return LOOPBACK.has(url.hostname.toLowerCase());
}

/** The server address, refused if the token would travel in clear text beyond this machine. */
export function checkServerUrl(address: string): URL {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    throw new Error(t("\"{0}\" is not a valid address (for example https://devfactory.lan).", address));
  }
  if (url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url))) {
    return url;
  }
  throw new Error(t("Use https:// for a server on another machine (http:// only for localhost): your sign-in travels in every request."));
}

/** Talks to the DevFactory server. Never logs or stores the token it sends. */
export class ServerClient implements DevFactoryApi {
  readonly baseUrl: string;
  /** The model the developer chose, looked at in every request. Undefined: the server's usual one. */
  chosenModel: () => ModelTier | undefined = () => undefined;

  constructor(
    address: string,
    private readonly tokens: TokenProvider,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 10 * 60_000, // a large proposal can take minutes
  ) {
    this.baseUrl = checkServerUrl(address).toString().replace(/\/+$/, "") + "/";
  }

  info(signal?: AbortSignal): Promise<ServerInfo> {
    return this.json("GET", "v1/info", undefined, signal, false);
  }

  whoami(signal?: AbortSignal): Promise<WhoAmI> {
    return this.json("GET", "v1/whoami", undefined, signal);
  }

  ask(request: AskRequest, signal?: AbortSignal): Promise<AskResponse> {
    return this.json("POST", "v1/assist/ask", this.withModel(request), signal);
  }

  propose(request: ProposeRequest, signal?: AbortSignal): Promise<Proposal> {
    return this.json("POST", "v1/assist/propose", this.withModel(request), signal);
  }

  askStream(request: AskRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    return this.stream("v1/assist/ask/stream", this.withModel(request), onText, signal);
  }

  agentStream(request: AgentRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    return this.stream("v1/assist/agent/stream", this.withModel(request), onText, signal);
  }

  summarize(request: SummaryRequest, signal?: AbortSignal): Promise<Summary> {
    return this.json("POST", "v1/assist/agent/summary", this.withModel(request), signal);
  }

  private withModel<T extends About>(request: T): T {
    return { ...request, model: request.model ?? this.chosenModel() };
  }

  private async stream(path: string, request: unknown, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    const response = await this.send("POST", path, request, signal, true);
    if (!response.body) {
      throw new ApiError(502, t("The server sent an empty answer."));
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let answer = "";
    const handle = (line: string): AskResponse | undefined => {
      if (!line.trim()) {
        return undefined;
      }
      const item = JSON.parse(line) as { delta?: string; done?: boolean; tokens?: number; error?: string; status?: number; auth?: string; calls?: ToolCall[] };
      if (item.error) {
        const status = item.status ?? 502;
        throw new ApiError(status, `${status}: ${item.error}`, item.auth === "sign_in" || status === 401);
      }
      if (item.delta) {
        answer += item.delta;
        onText(item.delta);
      }
      return item.done || item.calls ? { answer, tokens: item.tokens ?? 0, ...(item.calls && { calls: item.calls }) } : undefined;
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const finished = handle(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          if (finished) {
            return finished;
          }
        }
        if (done) {
          const finished = handle(buffer);
          if (finished) {
            return finished;
          }
          throw new ApiError(502, t("The answer was cut off before the end."));
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        throw new CancelledError();
      }
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  review(request: ReviewRequest, signal?: AbortSignal): Promise<Review> {
    return this.json("POST", "v1/assist/review", this.withModel(request), signal);
  }

  writeGuide(request: GuideRequest, signal?: AbortSignal): Promise<GuidePart> {
    return this.json("POST", "v1/assist/guide", request, signal);
  }

  weekSummary(to: string): Promise<WeekSummary> {
    return this.json("GET", `v1/usage/summary?to=${encodeURIComponent(to)}`, undefined, undefined);
  }

  usage(from: string, to: string, everybody: boolean, signal?: AbortSignal): Promise<UsageReport> {
    return this.json("GET", `v1/usage${everybody ? "/team" : ""}?${new URLSearchParams({ from, to })}`, undefined, signal);
  }

  setLimit(user: string | undefined, tokens: number | null): Promise<unknown> {
    return this.json("PUT", "v1/usage/limits", { user, tokens }, undefined);
  }

  rate(rating: Rating): Promise<unknown> {
    return this.json("POST", "v1/feedback", rating, undefined);
  }

  complete(request: CompleteRequest, signal?: AbortSignal): Promise<Completion> {
    return this.json("POST", "v1/assist/complete", request, signal);
  }

  nextEdit(request: NextEditRequest, signal?: AbortSignal): Promise<NextEdit> {
    return this.json("POST", "v1/assist/next-edit", request, signal);
  }

  team(signal?: AbortSignal): Promise<{ items: TeamItem[] }> {
    return this.json("GET", "v1/team", undefined, signal);
  }

  saveTeamItem({ kind, name, text, project, mode }: Pick<TeamItem, "kind" | "name" | "text" | "project" | "mode">, isNew: boolean): Promise<unknown> {
    return this.json("PUT", teamPath(kind, name), { text, project, mode, new: isNew }, undefined);
  }

  deleteTeamItem(kind: string, name: string): Promise<unknown> {
    return this.json("DELETE", teamPath(kind, name), undefined, undefined);
  }

  createJob(request: JobRequest, signal?: AbortSignal): Promise<JobSummary> {
    return this.json("POST", "v1/jobs", request, signal);
  }

  listJobs(signal?: AbortSignal): Promise<{ jobs: JobSummary[] }> {
    return this.json("GET", "v1/jobs", undefined, signal);
  }

  getJob(id: string, signal?: AbortSignal): Promise<Job> {
    return this.json("GET", `v1/jobs/${encodeURIComponent(id)}`, undefined, signal);
  }

  cancelJob(id: string, signal?: AbortSignal): Promise<JobSummary> {
    return this.json("POST", `v1/jobs/${encodeURIComponent(id)}/cancel`, {}, signal);
  }

  async downloadArtifacts(id: string, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await this.send("GET", `v1/jobs/${encodeURIComponent(id)}/artifacts.zip`, undefined, signal, true);
    return new Uint8Array(await response.arrayBuffer());
  }

  private async json<T>(method: string, path: string, body: unknown, signal: AbortSignal | undefined, authenticate = true): Promise<T> {
    const response = await this.send(method, path, body, signal, authenticate);
    const text = await response.text();
    if (!text) {
      throw new ApiError(response.status, t("The server sent an empty answer."));
    }
    return JSON.parse(text) as T;
  }

  private async send(method: string, path: string, body: unknown, signal: AbortSignal | undefined, authenticate: boolean): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      if (authenticate) {
        const token = await this.tokens(attempt > 0);
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      }
      const timeout = AbortSignal.timeout(this.timeoutMs);
      let response: Response;
      try {
        response = await this.fetchImpl(this.baseUrl + path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (error) {
        if (signal?.aborted) {
          throw new CancelledError();
        }
        if (timeout.aborted) {
          throw new ApiError(408, t("The server took too long to answer."));
        }
        const reason = error instanceof Error ? ((error.cause as Error | undefined)?.message ?? error.message) : String(error);
        throw new ApiError(0, t("Cannot reach the DevFactory server at {0}: {1}", this.baseUrl, reason));
      }
      if (response.ok) {
        return response;
      }
      const { message, signIn } = await readError(response);
      if (response.status === 401 && authenticate && attempt === 0) {
        continue; // once more with a refreshed token: it may have just expired
      }
      throw new ApiError(response.status, message, signIn || response.status === 401);
    }
  }
}

const teamPath = (kind: string, name: string) => `v1/team/${encodeURIComponent(kind)}/${encodeURIComponent(name)}`;

async function readError(response: Response): Promise<{ message: string; signIn: boolean }> {
  const text = await response.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: string; auth?: string };
    return { message: `${response.status}: ${body.error ?? text}`, signIn: body.auth === "sign_in" };
  } catch {
    return { message: `${response.status}: ${text.slice(0, 300)}`, signIn: false };
  }
}

import { t } from "./i18n";
import type { Secrets } from "./secrets";
import type {
  About, AgentRequest, AskRequest, AskResponse, CompleteRequest, Completion, NextEdit, NextEditRequest, GuidePart, GuideRequest, ModelSettings, ModelTier, Proposal, ProposeRequest, Rating, Review, ReviewRequest, ServerInfo, ServerStatus, Summary, SummaryRequest, TeamItem, UsageReport, WeekSummary, WhoAmI,
} from "./models";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The server asked for a (new) company sign-in. */
    readonly needsSignIn = false,
    /** Of the system, if the request did not arrive ("ECONNREFUSED"). */
    readonly code?: string,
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
  /** `onText` gets all the model has written so far, each time there is more, if the server can tell. */
  propose(request: ProposeRequest, signal?: AbortSignal, onText?: (written: string) => void): Promise<Proposal>;
  review(request: ReviewRequest, signal?: AbortSignal): Promise<Review>;
  /** Writes a part of the project guide (servers with "project_guide"). */
  writeGuide(request: GuideRequest, signal?: AbortSignal): Promise<GuidePart>;
  /** The tokens used between two days (2026-01-31): one's own, or everybody's for the managers (servers with "usage"). */
  usage(from: string, to: string, everybody: boolean, signal?: AbortSignal): Promise<UsageReport>;
  /** The week that ends on a day, for the managers (servers with "summary"). */
  weekSummary(to: string): Promise<WeekSummary>;
  /** How the server is doing, for the managers (servers with "status"). */
  serverStatus(): Promise<ServerStatus>;
  /** The local model in use (servers with "model_settings"). */
  modelSettings(): Promise<ModelSettings>;
  /** The models of a model server. */
  findModels(url: string): Promise<{ url: string; models: string[] }>;
  /** Uses another model from now on. */
  saveModel(url: string, strong: string, fast: string): Promise<ModelSettings>;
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
  /** Hides the passwords and keys of what goes to a model. Undefined: everything goes as it is. */
  secrets: () => Secrets | undefined = () => undefined;
  /** The request with that signal waits for its turn in the server, or no longer. */
  onWaiting: (signal: AbortSignal, waiting: boolean) => void = () => undefined;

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
    return this.model("v1/assist/ask", this.withModel(request), signal);
  }

  async propose(request: ProposeRequest, signal?: AbortSignal, onText?: (written: string) => void): Promise<Proposal> {
    const reply = await this.model<Proposal>("v1/assist/propose", { ...this.withModel(request), stream: onText && true }, signal, onText);
    return { ...reply, changes: this.restored(reply.changes) };
  }

  askStream(request: AskRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    return this.stream("v1/assist/ask/stream", this.withModel(request), onText, signal);
  }

  agentStream(request: AgentRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    return this.stream("v1/assist/agent/stream", this.withModel(request), onText, signal);
  }

  summarize(request: SummaryRequest, signal?: AbortSignal): Promise<Summary> {
    return this.model("v1/assist/agent/summary", this.withModel(request), signal);
  }

  private withModel<T extends About>(request: T): T {
    return { ...request, model: request.model ?? this.chosenModel() };
  }

  private async stream(path: string, request: unknown, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    const secrets = this.secrets();
    const response = await this.send("POST", path, secrets?.hide(request) ?? request, signal, true);
    let answer = "";
    const last = await this.lines<Partial<AskResponse> & { delta?: string; done?: boolean }>(response, (item) => {
      if (item.delta) {
        answer += item.delta;
        onText(item.delta);
      }
      return Boolean(item.done || item.calls);
    }, signal);
    secrets?.written([answer, last.calls]);
    return { answer, tokens: last.tokens ?? 0, ...(last.calls && { calls: secrets?.showInCalls(last.calls) ?? last.calls }) };
  }

  /** Reads an answer that comes in lines, each a JSON object, until `isLast`. The server may first say that others go before. */
  private async lines<T extends object>(response: Response, isLast: (item: T) => boolean, signal?: AbortSignal): Promise<T> {
    if (!response.body) {
      throw new ApiError(502, t("The server sent an empty answer."));
    }
    let waiting = false;
    const wait = (now: boolean) => {
      if (signal && now !== waiting) {
        waiting = now;
        this.onWaiting(signal, now);
      }
    };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const handle = (line: string): T | undefined => {
      if (!line.trim()) {
        return undefined;
      }
      const item = JSON.parse(line) as T & { error?: string; status?: number; auth?: string; waiting?: boolean };
      wait(item.waiting === true);
      if (item.error) {
        const status = item.status ?? 502;
        throw new ApiError(status, `${status}: ${item.error}`, item.auth === "sign_in" || status === 401);
      }
      return isLast(item) ? item : undefined;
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
      wait(false);
      reader.releaseLock();
    }
  }

  review(request: ReviewRequest, signal?: AbortSignal): Promise<Review> {
    return this.model("v1/assist/review", this.withModel(request), signal);
  }

  writeGuide(request: GuideRequest, signal?: AbortSignal): Promise<GuidePart> {
    return this.model("v1/assist/guide", request, signal);
  }

  weekSummary(to: string): Promise<WeekSummary> {
    return this.json("GET", `v1/usage/summary?to=${encodeURIComponent(to)}`, undefined, undefined);
  }

  serverStatus(): Promise<ServerStatus> {
    return this.json("GET", "v1/status", undefined, undefined);
  }

  modelSettings(): Promise<ModelSettings> {
    return this.json("GET", "v1/model", undefined, undefined);
  }

  findModels(url: string): Promise<{ url: string; models: string[] }> {
    return this.json("POST", "v1/model/find", { url }, undefined);
  }

  saveModel(url: string, strong: string, fast: string): Promise<ModelSettings> {
    return this.json("PUT", "v1/model", { url, strong, fast }, undefined);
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

  async complete(request: CompleteRequest, signal?: AbortSignal): Promise<Completion> {
    return this.restored(await this.model<Completion>("v1/assist/complete", request, signal));
  }

  async nextEdit(request: NextEditRequest, signal?: AbortSignal): Promise<NextEdit> {
    return this.restored(await this.model<NextEdit>("v1/assist/next-edit", request, signal));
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

  /** Asks a model for something: without the passwords and keys of the code, and maybe after waiting for a turn. */
  private async model<T extends object>(path: string, request: unknown, signal?: AbortSignal, onText?: (written: string) => void): Promise<T> {
    let written = "";
    const secrets = this.secrets();
    const response = await this.send("POST", path, secrets?.hide(request) ?? request, signal, true, "application/json, application/x-ndjson");
    const result = response.headers.get("Content-Type")?.startsWith("application/x-ndjson")
      ? (await this.lines<{ result?: T; delta?: string; again?: boolean }>(response, (item) => {
        if (item.delta || item.again) {
          written = item.again ? "" : written + item.delta;
          onText?.(written);
        }
        return Boolean(item.result);
      }, signal)).result!
      : await this.read<T>(response);
    secrets?.written(result);
    return result;
  }

  /** In code that goes to a file, the real passwords and keys instead of their placeholders. */
  private restored<T>(value: T): T {
    return this.secrets()?.show(value) ?? value;
  }

  private async json<T>(method: string, path: string, body: unknown, signal: AbortSignal | undefined, authenticate = true): Promise<T> {
    return this.read<T>(await this.send(method, path, body, signal, authenticate));
  }

  private async read<T>(response: Response): Promise<T> {
    const text = await response.text();
    if (!text) {
      throw new ApiError(response.status, t("The server sent an empty answer."));
    }
    return JSON.parse(text) as T;
  }

  private async send(method: string, path: string, body: unknown, signal: AbortSignal | undefined, authenticate: boolean, accept = "application/json"): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { Accept: accept };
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
        const cause = error instanceof Error ? (error.cause as NodeJS.ErrnoException | undefined) : undefined;
        const reason = cause?.message || cause?.code || (error instanceof Error ? error.message : String(error));
        throw new ApiError(0, t("Cannot reach the DevFactory server at {0}: {1}", this.baseUrl, reason), false, cause?.code);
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

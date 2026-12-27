// A small client of the Model Context Protocol: it connects the agent to the tools of other programs (issues, a
// database, documentation...). Only what the agent needs: list the tools and call them, over a program's standard
// input and output or over HTTP.
import { ChildProcess, spawn } from "node:child_process";
import { t } from "./i18n";
import { checkServerUrl } from "./serverClient";

const PROTOCOL = "2025-06-18";
const START_MS = 60_000; // npx may have to download it the first time
const CALL_MS = 120_000;

/** One server, as other programs write it too. "${env:NAME}" takes a value from the environment. */
export interface McpSettings {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/** A tool, as it is described to the model. */
export interface ExternalTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface Reply {
  id?: number | string;
  method?: string;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

const fill = (text: string) => text.replace(/\$\{env:([^}]+)\}/g, (_, name: string) => process.env[name] ?? "");
const fillAll = (values: Record<string, string> = {}) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, fill(String(v))]));

/** What a server runs or where it is, to compare with what the company allows. */
export function describeMcp(settings: McpSettings): string {
  return settings.url ?? [settings.command ?? "", ...(settings.args ?? [])].join(" ").trim();
}

/** The company allows a command or an address by its beginning, or everything with "*". */
export function isAllowed(settings: McpSettings, allowed: string[]): boolean {
  const what = describeMcp(settings);
  return Boolean(what) && allowed.some((entry) => entry === "*" || what === entry || (what.startsWith(entry) && (/[/ ]$/.test(entry) || /^[ /?]/.test(what.slice(entry.length)))));
}

interface Transport {
  request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>>;
  notify(method: string): Promise<void>;
  close(): void;
}

export class McpServer {
  private constructor(readonly name: string, private readonly transport: Transport, readonly tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>) {}

  static async connect(name: string, settings: McpSettings, signal?: AbortSignal): Promise<McpServer> {
    const transport: Transport = settings.url ? new HttpTransport(settings) : new ProgramTransport(settings);
    try {
      const hello = { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "patogramer", version: "1" } };
      await transport.request("initialize", hello, START_MS, signal);
      await transport.notify("notifications/initialized");
      const tools: McpServer["tools"] = [];
      let cursor: unknown;
      do {
        const page = await transport.request("tools/list", cursor ? { cursor } : {}, START_MS, signal);
        for (const tool of (page.tools ?? []) as Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>) {
          tools.push({ name: tool.name, description: tool.description ?? "", inputSchema: { ...tool.inputSchema, type: "object" } });
        }
        cursor = page.nextCursor;
      } while (cursor && tools.length < 500);
      return new McpServer(name, transport, tools);
    } catch (error) {
      transport.close();
      throw error;
    }
  }

  /** The text a tool gives back. */
  async call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const result = await this.transport.request("tools/call", { name: tool, arguments: args }, CALL_MS, signal);
    const text = ((result.content ?? []) as Array<{ type: string; text?: string; resource?: { text?: string } }>)
      .map((part) => part.text ?? part.resource?.text ?? `(${part.type})`)
      .join("\n");
    const all = text || (result.structuredContent ? JSON.stringify(result.structuredContent) : "(nothing)");
    return result.isError ? `Error: ${all}` : all;
  }

  close(): void {
    this.transport.close();
  }
}

/** Names the model can use for the tools of several servers: letters, numbers, "_" and "-", up to 64, all different. */
export function externalTools(servers: McpServer[], max = 60): Map<string, { server: McpServer; tool: string; described: ExternalTool }> {
  const named = new Map<string, { server: McpServer; tool: string; described: ExternalTool }>();
  for (const server of servers) {
    for (const tool of server.tools) {
      const base = `${server.name}__${tool.name}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
      let name = base;
      for (let i = 2; named.has(name); i++) {
        name = `${base}_${i}`;
      }
      if (named.size < max) {
        named.set(name, { server, tool: tool.name, described: { name, description: tool.description.slice(0, 1000), parameters: tool.inputSchema } });
      }
    }
  }
  return named;
}

/** Waits for an answer, but not for ever. */
function within<T>(work: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error(t("Cancelled.")));
    const timer = setTimeout(() => reject(new Error(t("It took too long to answer."))), timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    });
  });
}

function resultOf(reply: Reply): Record<string, unknown> {
  if (reply.error) {
    throw new Error(reply.error.message ?? "error");
  }
  return reply.result ?? {};
}

/** A program on this computer: one JSON message per line. */
class ProgramTransport implements Transport {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private buffer = "";
  private errors = "";
  private ended: Error | undefined;

  constructor(settings: McpSettings) {
    if (!settings.command) {
      throw new Error(t("It needs a command or a url."));
    }
    const windows = process.platform === "win32";
    // On Windows, npx and the like are .cmd files, that only the shell can run.
    const quote = (text: string) => (windows && /[\s&|<>^"%()]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
    const args = (settings.args ?? []).map((arg) => quote(fill(String(arg))));
    this.child = spawn(quote(fill(settings.command)), args, { env: { ...process.env, ...fillAll(settings.env) }, shell: windows, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout!.setEncoding("utf8").on("data", (chunk: string) => this.receive(chunk));
    this.child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (this.errors = (this.errors + chunk).slice(-500)));
    this.child.stdin!.on("error", () => undefined); // it ended: told below
    this.child.on("error", (error) => this.end(error));
    this.child.on("close", (code) => this.end(new Error(t("It ended with code {0}. {1}", code ?? "?", this.errors.trim()))));
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      let message: Reply;
      try {
        message = JSON.parse(line) as Reply;
      } catch {
        continue; // not a message
      }
      if (message.method && message.id !== undefined) {
        // It asks for something (a model, the folders...): nothing is offered.
        this.write({ id: message.id, ...(message.method === "ping" ? { result: {} } : { error: { code: -32601, message: "Not supported" } }) });
      } else if (typeof message.id === "number") {
        this.waiting.get(message.id)?.resolve(message);
        this.waiting.delete(message.id);
      }
    }
  }

  private end(error: Error): void {
    this.ended ??= error;
    for (const { reject } of this.waiting.values()) {
      reject(this.ended);
    }
    this.waiting.clear();
  }

  private write(message: object): void {
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  async request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.ended) {
      throw this.ended;
    }
    const id = this.nextId++;
    const reply = new Promise<Reply>((resolve, reject) => this.waiting.set(id, { resolve, reject }));
    this.write({ id, method, params });
    return resultOf(await within(reply, timeoutMs, signal));
  }

  async notify(method: string): Promise<void> {
    this.write({ method });
  }

  close(): void {
    this.child.stdin!.end();
    if (process.platform === "win32" && this.child.pid && this.child.exitCode === null) {
      spawn("taskkill", ["/pid", String(this.child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => undefined);
    } else {
      this.child.kill();
    }
  }
}

/** A service: every message is a POST, answered with JSON or with a stream of events. */
class HttpTransport implements Transport {
  private readonly url: URL;
  private readonly headers: Record<string, string>;
  private nextId = 1;
  private readonly closed = new AbortController();

  constructor(settings: McpSettings) {
    this.url = checkServerUrl(fill(settings.url!));
    this.headers = { ...fillAll(settings.headers), "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  }

  private async post(message: object, signal: AbortSignal): Promise<Response> {
    const response = await fetch(this.url, { method: "POST", headers: this.headers, body: JSON.stringify({ jsonrpc: "2.0", ...message }), signal, redirect: "error" });
    const session = response.headers.get("mcp-session-id");
    if (session) {
      this.headers["Mcp-Session-Id"] = session;
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    return response;
  }

  async request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const stop = AbortSignal.any([this.closed.signal, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    const response = await this.post({ id, method, params }, stop);
    const result = resultOf(response.headers.get("content-type")?.includes("text/event-stream") ? await fromEvents(response, id) : ((await response.json()) as Reply));
    if (method === "initialize") {
      this.headers["MCP-Protocol-Version"] = String(result.protocolVersion ?? PROTOCOL);
    }
    return result;
  }

  async notify(method: string): Promise<void> {
    await (await this.post({ method }, AbortSignal.any([this.closed.signal, AbortSignal.timeout(START_MS)]))).body?.cancel();
  }

  close(): void {
    this.closed.abort();
  }
}

/** The answer with this id, among the events of a response. */
async function fromEvents(response: Response, id: number): Promise<Reply> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n");
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const data = buffer.slice(0, end).split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      buffer = buffer.slice(end + 2);
      const message = data ? (JSON.parse(data) as Reply) : undefined;
      if (message?.id === id && !message.method) {
        return message;
      }
    }
  }
  throw new Error(t("The answer was cut off before the end."));
}

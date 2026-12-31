// The applications the agent starts to try its work: they stay on in its copy of the project until it stops them or its
// task ends. It can only call those, at the port each one was given.
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import { MAX_CHECK_OUTPUT, Program, StartProgram, startProgram, stripAnsi, tail } from "./check";
import { ToolError } from "./toolbox";

const MAX_APPS = 3;
const START_MS = 120_000;
/** Without a port to wait for: time for it to fail, if it is going to. */
const SETTLE_MS = 3000;
const POLL_MS = 250;
const HOLD_MS = 300;
const CALL_MS = 60_000;
const MAX_BODY = 2_000_000;
const HOSTS = ["127.0.0.1", "::1"];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];

interface App {
  id: string;
  command: string;
  port?: number;
  /** Where it listens. */
  host?: string;
  program: Program;
  /** What it has written since somebody looked. */
  unread: string;
  exitCode?: number;
}

interface AppCall {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export class Apps {
  private readonly all: App[] = [];

  /** `behind`: they run behind something that listens before they do (Docker). */
  constructor(private readonly startMs = START_MS, private readonly settleMs = SETTLE_MS, private readonly launch: StartProgram = startProgram, private readonly behind = false) {}

  async start(command: string, port: number | undefined, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string> {
    if (this.all.filter((app) => app.exitCode === undefined).length >= MAX_APPS) {
      throw new ToolError(`there are ${MAX_APPS} applications running: stop one with stop_app.`);
    }
    if (port !== undefined && (port < 1 || port > 65_535 || !Number.isInteger(port))) {
      throw new ToolError(`${port} is not a port.`);
    }
    if (port !== undefined && (await listening(port))) {
      throw new ToolError(`port ${port} is already in use by another program, that is not yours: choose another port.`);
    }
    const app: App = { id: `app${this.all.length + 1}`, command, port, unread: "", program: this.launch(command, cwd, env, port) };
    this.all.push(app);
    app.program.onOutput((text) => (app.unread = (app.unread + text).slice(-MAX_CHECK_OUTPUT * 4)));
    void app.program.ended.then((code) => (app.exitCode = code), (error: Error) => {
      app.unread += error.message;
      app.exitCode = 1;
    });
    const until = Date.now() + (port === undefined ? this.settleMs : this.startMs);
    while (app.exitCode === undefined && Date.now() < until) {
      signal.throwIfAborted();
      app.host = port === undefined ? undefined : await listening(port, this.behind);
      if (app.host) {
        return `${app.id} listens on port ${port}. Call it with call_app at http://localhost:${port}/.\n${this.read(app)}`;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    if (app.exitCode !== undefined) {
      return `It ended by itself (exit code ${app.exitCode}).\n${this.read(app)}`;
    }
    if (port === undefined) {
      return `${app.id} is running.\n${this.read(app)}`;
    }
    app.program.stop();
    return `It did not listen on port ${port} in ${Math.round(this.startMs / 1000)} seconds, and was stopped.\n${this.read(app)}`;
  }

  output(id: string | undefined): string {
    const app = this.find(id);
    return `${app.id} ${app.exitCode === undefined ? "is running" : `has ended (exit code ${app.exitCode})`}.\n${this.read(app)}`;
  }

  async stop(id: string | undefined): Promise<string> {
    const app = this.find(id);
    if (app.exitCode === undefined) {
      app.program.stop();
      await Promise.race([app.program.ended.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
    return `${app.id} is stopped.\n${this.read(app)}`;
  }

  /** Sends a request to one of the applications, and to nothing else: neither another port nor another computer. */
  async call({ url, method = "GET", headers = {}, body }: AppCall, limit: number, signal: AbortSignal): Promise<string> {
    const { address, host } = this.reach(url);
    if (!METHODS.includes(method)) {
      throw new ToolError(`"method" must be one of: ${METHODS.join(", ")}.`);
    }
    const typed: Record<string, string> = body !== undefined && !Object.keys(headers).some((name) => name.toLowerCase() === "content-type") ? { "Content-Type": "application/json" } : {};
    const { status, received, content } = await request(address, host, method, { ...typed, ...headers }, body, signal);
    const type = String(received["content-type"] ?? "");
    const readable = !content.includes(0);
    const text = readable ? content.toString("utf8") : `(${content.length} bytes that are not text)`;
    const head = [`${status} ${http.STATUS_CODES[status] ?? ""}`.trim(), ...Object.entries(received).filter(([name]) => name !== "date" && name !== "connection").map(([name, value]) => `${name}: ${[value].flat().join("; ")}`)].join("\n");
    const room = Math.max(0, limit - head.length - 60);
    return `${head}\n\n${text.length > room ? `${text.slice(0, room)}\n(cut: ${text.length} characters${type ? ` of ${type}` : ""})` : text || "(empty)"}`;
  }

  /** The address of one of the applications, and where it listens. */
  reach(url: string): { address: URL; host: string } {
    let address: URL;
    try {
      address = new URL(url);
    } catch {
      throw new ToolError(`${url} is not an address.`);
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname) && /^https?:$/.test(address.protocol);
    const app = local ? this.all.find((a) => a.port === Number(address.port || (address.protocol === "https:" ? 443 : 80)) && a.exitCode === undefined) : undefined;
    if (!app?.host) {
      const mine = this.all.filter((a) => a.host && a.exitCode === undefined).map((a) => `http://localhost:${a.port}/`);
      throw new ToolError(`only the applications you have started can be called${mine.length ? `: ${mine.join(", ")}` : ". Start one with start_app, with its port"}.`);
    }
    return { address, host: app.host };
  }

  /** Whether an address is of one of the applications. */
  isMine(url: string): boolean {
    try {
      return Boolean(this.reach(url));
    } catch {
      return false;
    }
  }

  /** Stops them all: the task has ended. */
  dispose(): void {
    this.all.filter((app) => app.exitCode === undefined).forEach((app) => app.program.stop());
  }

  private find(id: string | undefined): App {
    const app = id === undefined ? this.all.at(-1) : this.all.find((a) => a.id === id);
    if (!app) {
      throw new ToolError(id === undefined ? "you have not started anything with start_app." : `there is no ${id}. There are: ${this.all.map((a) => a.id).join(", ") || "none"}.`);
    }
    return app;
  }

  private read(app: App): string {
    const text = tail(stripAnsi(app.unread)).trim();
    app.unread = "";
    return text || "(it has written nothing new)";
  }
}

/** The address of this computer where something listens on a port, if something does. `stays`: and does not hang up at once. */
async function listening(port: number, stays = false): Promise<string | undefined> {
  const open = await Promise.all(HOSTS.map((host) => new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port });
    const end = (result: boolean) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(1000, () => end(false));
    socket.once("connect", () => (stays ? setTimeout(() => end(true), HOLD_MS) : end(true))).once("close", () => end(false)).once("error", () => end(false));
  })));
  return HOSTS.find((_, i) => open[i]);
}

function request(address: URL, host: string, method: string, headers: Record<string, string>, body: string | undefined, signal: AbortSignal): Promise<{ status: number; received: http.IncomingHttpHeaders; content: Buffer }> {
  return new Promise((resolve, reject) => {
    const secure = address.protocol === "https:";
    // Its certificate is one for development, that nobody has signed; and it never leaves this computer.
    const options = { host, port: address.port, path: address.pathname + address.search, method, signal, timeout: CALL_MS, headers: { Host: address.host, ...(body !== undefined && { "Content-Length": Buffer.byteLength(body) }), ...headers }, ...(secure && { rejectUnauthorized: false, servername: "localhost" }) };
    const sent = (secure ? https : http).request(options, (response) => {
      const pieces: Buffer[] = [];
      let size = 0;
      const end = () => resolve({ status: response.statusCode ?? 0, received: response.headers, content: Buffer.concat(pieces) });
      response.on("data", (piece: Buffer) => {
        pieces.push(piece);
        size += piece.length;
        if (size > MAX_BODY) {
          end();
          response.destroy();
        }
      });
      response.on("end", end).on("error", reject);
    });
    sent.on("timeout", () => sent.destroy(new Error(`it did not answer in ${CALL_MS / 1000} seconds`))).on("error", reject);
    sent.end(body);
  });
}

// Opens a page of an application of the agent in the browser of this computer, with nobody seeing it, and says what it
// shows. The browser starts with a profile of its own, that is deleted: it has no session nor password of the developer.
import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Readable, Writable } from "node:stream";
import { ToolError, type ToolResult } from "./toolbox";

const LOAD_MS = 30_000;
const ANSWER_MS = 20_000;
/** Without requests for this long, the page is ready. */
const QUIET_MS = 700;
const MAX_QUIET_MS = 6000;
const MAX_PROBLEMS = 30;
const MAX_PROBLEM = 500;
const WINDOW = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 1, mobile: true };

/** Edge, Chrome or Chromium, if there is one. */
export function findBrowser(platform = process.platform, env = process.env, exists: (file: string) => boolean = fs.existsSync): string | undefined {
  const places = platform === "win32"
    ? [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter((folder) => folder !== undefined)
      .flatMap((folder) => ["Microsoft\\Edge\\Application\\msedge.exe", "Google\\Chrome\\Application\\chrome.exe"].map((name) => path.win32.join(folder, name)))
    : platform === "darwin"
      ? ["Google Chrome", "Microsoft Edge", "Chromium"].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`)
      : (env.PATH ?? "").split(":").filter(Boolean).flatMap((folder) => ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"].map((name) => path.posix.join(folder, name)));
  return places.find(exists);
}

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string } };

/** The DevTools protocol, through two pipes: no port is opened. */
class Devtools {
  private next = 0;
  private readonly waiting = new Map<number, { resolve(result: Record<string, unknown>): void; reject(error: Error): void }>();
  private rest: Buffer = Buffer.alloc(0);
  session: string | undefined;

  constructor(private readonly input: Writable, output: Readable, private readonly onEvent: (method: string, params: Record<string, unknown>) => void) {
    input.on("error", () => this.end()); // it has closed
    output.on("data", (piece: Buffer) => this.read(piece)).on("close", () => this.end()).on("error", () => this.end());
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new ToolError(`the browser did not answer (${method}).`));
      }, ANSWER_MS);
      this.waiting.set(id, {
        resolve: (result) => (clearTimeout(timer), resolve(result)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      this.input.write(`${JSON.stringify({ id, method, params, sessionId: this.session })}\0`);
    });
  }

  end(): void {
    this.waiting.forEach(({ reject }) => reject(new ToolError("the browser has closed.")));
    this.waiting.clear();
  }

  private read(piece: Buffer): void {
    this.rest = Buffer.concat([this.rest, piece]);
    for (let end = this.rest.indexOf(0); end >= 0; end = this.rest.indexOf(0)) {
      const message = JSON.parse(this.rest.subarray(0, end).toString("utf8")) as Message;
      this.rest = this.rest.subarray(end + 1);
      const asked = message.id === undefined ? undefined : this.waiting.get(message.id);
      if (asked) {
        this.waiting.delete(message.id!);
        message.error ? asked.reject(new ToolError(`the browser says: ${message.error.message}`)) : asked.resolve(message.result ?? {});
      } else if (message.method) {
        this.onEvent(message.method, message.params ?? {});
      }
    }
  }
}

/** What went wrong in a page, by the events of the browser. */
class PageEvents {
  readonly problems: string[] = [];
  readonly pending = new Set<string>();
  private readonly urls = new Map<string, string>();
  loaded = false;
  status: number | undefined;
  lastChange = Date.now();

  on(method: string, params: Record<string, any>): void { // eslint-disable-line @typescript-eslint/no-explicit-any
    switch (method) {
      case "Page.loadEventFired":
        this.loaded = true;
        break;
      case "Runtime.exceptionThrown":
        this.add("error", params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text);
        break;
      case "Runtime.consoleAPICalled":
        if (params.type === "error" || params.type === "warning" || params.type === "assert") {
          this.add(params.type, (params.args ?? []).map((a: { value?: unknown; description?: string }) => (a.value === undefined ? a.description ?? "" : typeof a.value === "string" ? a.value : JSON.stringify(a.value))).join(" "));
        }
        break;
      case "Log.entryAdded":
        if (params.entry?.level === "error" && params.entry.source !== "network") { // those come below, with their address
          this.add("error", params.entry.text);
        }
        break;
      case "Network.requestWillBeSent":
        this.urls.set(params.requestId, params.request?.url ?? "");
        this.change(() => this.pending.add(params.requestId));
        break;
      case "Network.responseReceived":
        if (params.type === "Document" && this.status === undefined) {
          this.status = params.response?.status;
        }
        if (params.response?.status >= 400) {
          this.add("request", `${params.response.status} ${params.response.url}`);
        }
        if (params.type === "EventSource") { // it never ends
          this.change(() => this.pending.delete(params.requestId));
        }
        break;
      case "Network.loadingFinished":
        this.change(() => this.pending.delete(params.requestId));
        break;
      case "Network.loadingFailed":
        this.change(() => this.pending.delete(params.requestId));
        if (!params.canceled) {
          this.add("request", `${params.errorText} ${this.urls.get(params.requestId) ?? ""}`);
        }
        break;
    }
  }

  private change(what: () => void): void {
    what();
    this.lastChange = Date.now();
  }

  private add(kind: string, text: unknown): void {
    const line = `${kind}: ${String(text ?? "").slice(0, MAX_PROBLEM)}`;
    if (this.problems.length < MAX_PROBLEMS && !this.problems.includes(line)) {
      this.problems.push(line);
    }
  }
}

interface Look {
  url: string;
  phone: boolean;
  /** The model sees images. */
  screenshot: boolean;
  /** Whether an address is of an application of the agent. */
  mine(url: string): boolean;
}

/** What a page shows once its scripts have run. */
export async function lookAtPage({ url, phone, screenshot, mine }: Look, limit: number, signal: AbortSignal, browser = findBrowser()): Promise<ToolResult> {
  if (!browser) {
    throw new ToolError("there is no Edge, Chrome or Chromium in this computer: use call_app instead, and say in the final answer that the page was not seen.");
  }
  signal.throwIfAborted();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-browser-"));
  const child = spawn(browser, [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking",
    "--disable-sync", "--mute-audio", ...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []), "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
  const events = new PageEvents();
  const devtools: Devtools = new Devtools(child.stdio[3] as Writable, child.stdio[4] as Readable, (method, params) => {
    if (method === "Page.javascriptDialogOpening") { // it would wait for somebody
      devtools.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => undefined);
    }
    events.on(method, params);
  });
  const stop = () => devtools.end();
  child.on("error", stop);
  signal.addEventListener("abort", stop);
  try {
    await devtools.send("Browser.setDownloadBehavior", { behavior: "deny" });
    const { targetId } = await devtools.send("Target.createTarget", { url: "about:blank" });
    devtools.session = (await devtools.send("Target.attachToTarget", { targetId, flatten: true })).sessionId as string;
    for (const domain of ["Page", "Runtime", "Log", "Network"]) {
      await devtools.send(`${domain}.enable`);
    }
    if (url.startsWith("https:")) { // its certificate is one for development, that nobody has signed
      await devtools.send("Security.setIgnoreCertificateErrors", { ignore: true });
    }
    await devtools.send("Emulation.setDeviceMetricsOverride", phone ? PHONE : WINDOW);
    const { errorText } = await devtools.send("Page.navigate", { url });
    if (errorText) {
      throw new ToolError(`the page could not be opened: ${String(errorText)}`);
    }
    await ready(events, signal);
    const shown = await devtools.send("Runtime.evaluate", { expression: "JSON.stringify([location.href, document.title, document.body ? document.body.innerText : ''])", returnByValue: true });
    const [address, title, text] = JSON.parse(String((shown.result as { value?: string } | undefined)?.value ?? '["","",""]')) as string[];
    if (!mine(address)) { // what others have there is not to be sent
      return { text: `The page went to another place, ${address.split(/[?#]/)[0]}, that is not of your applications: it was not read.${problemsText(events)}` };
    }
    const image = screenshot ? String((await devtools.send("Page.captureScreenshot", { format: "jpeg", quality: 70 })).data ?? "") : "";
    return { text: pageText({ address, title, text }, events, limit, Boolean(image)), ...(image && { image }) };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
    await close(child, devtools, profile);
  }
}

async function ready(events: PageEvents, signal: AbortSignal): Promise<void> {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
  for (const until = Date.now() + LOAD_MS; !events.loaded && Date.now() < until;) {
    signal.throwIfAborted();
    await pause();
  }
  for (const until = Date.now() + MAX_QUIET_MS; Date.now() < until && (events.pending.size > 0 || Date.now() - events.lastChange < QUIET_MS);) {
    signal.throwIfAborted();
    await pause();
  }
}

const problemsText = ({ problems }: PageEvents) => (problems.length ? `\nProblems:\n${problems.map((p) => `- ${p}`).join("\n")}` : "\nNo errors in its console, and no request failed.");

function pageText({ address, title, text }: { address: string; title: string; text: string }, events: PageEvents, limit: number, image: boolean): string {
  const head = [
    `${address}${events.status === undefined ? "" : ` (${events.status})`}`, `Title: ${title || "(none)"}`,
    ...(events.loaded ? [] : ["It had not finished loading."]),
    ...(image ? ["Its screenshot goes with this answer."] : []),
  ].join("\n") + problemsText(events);
  const clean = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const room = Math.max(0, limit - head.length - 80);
  return `${head}\nText:\n${clean.length > room ? `${clean.slice(0, room)}\n(cut: ${clean.length} characters)` : clean || "(the page shows no text)"}`;
}

async function close(child: ChildProcess, devtools: Devtools, profile: string): Promise<void> {
  const ended = new Promise<void>((resolve) => (child.exitCode !== null || child.pid === undefined ? resolve() : child.once("exit", () => resolve())));
  devtools.session = undefined;
  devtools.send("Browser.close").catch(() => undefined);
  const late = setTimeout(() => child.kill(), 3000);
  await ended;
  clearTimeout(late);
  devtools.end();
  // Its last processes may still have a file open.
  await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
}

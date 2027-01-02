// The two modes of the command line: "chat" answers about the project without changing it, and "code" does a task in a
// copy of the project and then asks whether to keep the changes.
import { checksIn } from "../agent/checks";
import { environmentText } from "../agent/prompts";
import { Outcome, runAgent } from "../core/agentLoop";
import { AgentTools, PlanStep } from "../core/agentTools";
import { findChecks, joinChecks } from "../core/check";
import { MAX_TEXT, conversationText, withContext } from "../core/context";
import type { Entry } from "../core/history";
import { t } from "../core/i18n";
import { unifiedDiff } from "../core/lineDiff";
import type { ToolCall } from "../core/models";
import { Answer, PermissionRequest, Permissions } from "../core/permissions";
import { askWithTools } from "../core/toolLoop";
import { Toolbox } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";
import { projectName, readText, toFull } from "../core/workspace";
import { applyChanges } from "./apply";
import type { Connection } from "./connect";
import type { Terminal } from "./terminal";

export type Mode = "chat" | "code";

const TOOL_CHARS = 60_000;
const CHECK_CHARS = 12_000;
/** The usual ones of the extension. */
const MAX_ROUNDS = 60;
const MAX_TOKENS = 2_000_000;
const MARKS: Record<PlanStep["status"], string> = { done: "x", doing: ">", pending: " " };

export class Session {
  private entries: Entry[] = [];
  /** What the developer allowed for good: until the program ends. */
  private readonly allowed = new Set<string>();

  constructor(private readonly root: string, private readonly connection: Connection, private readonly terminal: Terminal) {}

  /** Starts another conversation. */
  forget(): void {
    this.entries = [];
  }

  async send(mode: Mode, text: string, signal: AbortSignal): Promise<void> {
    if (text.length > MAX_TEXT) {
      throw new Error(t("The message is too long: {0} characters at most.", MAX_TEXT));
    }
    const question = withContext(text, [conversationText(this.entries, MAX_TEXT - text.length - 10)]);
    const answer = mode === "chat" ? await this.ask(question, signal) : await this.work(question, signal);
    const time = new Date().toISOString();
    this.entries.push({ id: "", time, role: "user", mode: mode === "chat" ? "ask" : "agent", text, files: [] });
    this.entries.push({ id: "", time, role: "assistant", kind: "answer", text: answer });
    if (mode === "code") { // told apart for the model: it did it, it did not just say it
      this.entries.splice(-1, 1, { id: "", time, role: "assistant", kind: "agent", text: answer } as Entry);
    }
  }

  private async ask(question: string, signal: AbortSignal): Promise<string> {
    const { root, terminal, connection: { client, info } } = this;
    const box = new Toolbox(root, { read: async (name) => readText(toFull(root, name)), unsaved: () => [] });
    const tools = info.features?.includes("tools") ? {
      names: Object.keys(box.tools), limit: info.tool_chars ?? TOOL_CHARS,
      run: (call: ToolCall, limit: number) => box.run(call, limit, signal), onCall: (call: ToolCall) => this.did(call),
    } : undefined;
    const project = await projectName(root);
    const { reply, tokens } = await askWithTools((use) => this.written((show) => client.askStream({ question, files: [], project, ...use }, show, signal)), tools, signal);
    this.spent(tokens);
    terminal.say();
    return reply.answer;
  }

  private async work(question: string, signal: AbortSignal): Promise<string> {
    const { root, terminal, connection: { info } } = this;
    if (!info.features?.includes("agent")) {
      throw new Error(t("This server has no agent mode, so there is only chat."));
    }
    terminal.note(t("Copying the project…"));
    const copy = await WorkCopy.create(root, [], [], signal);
    try {
      let answer: string;
      let failure: unknown;
      try {
        answer = await this.runTask(copy, question, signal);
      } catch (error) {
        failure = error;
        answer = t("Not finished: this is what was done so far.");
      }
      const left = await this.deliver(copy, failure === undefined ? undefined : answer);
      if (failure !== undefined) {
        throw failure;
      }
      return `${answer}\n\n(${left})`;
    } finally {
      copy.dispose();
    }
  }

  private async runTask(copy: WorkCopy, question: string, signal: AbortSignal): Promise<string> {
    const { root, terminal, connection: { client, info } } = this;
    const parts = findChecks(copy.folder);
    const check = joinChecks(parts);
    const box = new Toolbox(copy.folder, { read: async (name) => copy.read(name), unsaved: () => [] });
    delete box.tools.git_history; // the copy has none
    const permissions = new Permissions("ask", (request, { always, risk }) => this.permit(request, always, risk, signal), this.allowed);
    const tools = new AgentTools(copy, box, permissions, {
      check, ...checksIn(copy, parts, false), changed: false,
      onPlan: (steps) => steps.forEach((step) => terminal.note(`  [${MARKS[step.status]}] ${step.text}`)),
      onOutput: () => undefined,
    });
    const run = (call: ToolCall, limit: number) => {
      this.did(call);
      return box.run(call, limit, signal);
    };
    let checks = 0;
    const verify = async (): Promise<Outcome | undefined> => {
      if (!(await tools.needsCheck())) {
        return undefined;
      }
      const call: ToolCall = { id: `check-${++checks}`, name: "run_check", arguments: {} };
      const { text } = await run(call, CHECK_CHARS);
      return tools.checked?.result.exitCode === 0 || tools.checkRefused ? undefined : { call, text };
    };
    const request = { question, files: [], project: await projectName(root), environment: environmentText(check, "ask", undefined), external: [] };
    try {
      const done = await runAgent({
        send: (use) => this.written((show) => client.agentStream({ ...request, ...use }, show, signal)),
        run, verify, signal,
        summarize: (steps) => client.summarize({ question, steps, project: request.project }, signal),
        names: Object.keys(box.tools), limit: info.tool_chars ?? TOOL_CHARS, maxRounds: MAX_ROUNDS, maxTokens: MAX_TOKENS,
        onStep: async () => undefined, onTokens: () => undefined,
      });
      this.spent(done.tokens);
      if (done.stopped) {
        terminal.error(t("It stopped before finishing: the task was too long."));
      }
      if (check && tools.checked?.result.exitCode !== 0 && (await copy.changes()).changes.length) {
        terminal.error(t("The project's check has not passed with these changes."));
      }
      return done.text;
    } finally {
      tools.dispose();
    }
  }

  /** Shows the changes and, if the developer wants them, puts them in the project. Says what was done, for the model. */
  private async deliver(copy: WorkCopy, title: string | undefined): Promise<string> {
    const { root, terminal } = this;
    const { changes, documents, skipped } = await copy.changes();
    if (skipped.length) {
      terminal.note(t("Not delivered, because they are not text or may hold secrets: {0}", skipped.join(", ")));
    }
    if (!changes.length && !documents.length) {
      terminal.note(t("No changes."));
      return "Nothing changed in the project.";
    }
    if (title) {
      terminal.say(title);
    }
    changes.forEach((change) => terminal.diff(unifiedDiff(change.path, change.before, change.after) || change.path));
    documents.forEach((document) => terminal.say(`${document.path} (${document.action})`));
    const count = changes.length + documents.length;
    if ((await terminal.choose(`${t("Apply the changes to {0} file(s)? (y/n)", count)} `, ["y", "s", "n"]) ?? "n") === "n") {
      terminal.say(t("Discarded"));
      return "The developer discarded these changes: the files are as they were.";
    }
    const clashes = await applyChanges(root, changes, documents);
    if (clashes.length) {
      terminal.error(t("Left as they are, because you changed the same meanwhile: {0}", clashes.join(", ")));
    }
    terminal.say(t("Applied to {0} file(s).", count - clashes.length));
    return `The developer applied the changes${clashes.length ? `, except those of ${clashes.join(", ")}` : ""}.`;
  }

  /** The changes are only in the copy, and are shown at the end: the developer is asked for what runs or leaves this computer. */
  private async permit(request: PermissionRequest, always: boolean, risk: string | undefined, signal: AbortSignal): Promise<{ answer: Answer }> {
    if (request.kind === "edit") {
      return { answer: "once" };
    }
    const { terminal } = this;
    terminal.say(`\n${request.title}${request.reason ? `: ${request.reason}` : ""}\n  ${request.detail}`);
    if (risk) {
      terminal.error(t("Look at it twice: it could affect things outside this project."));
    }
    const answer = await terminal.choose(`${always ? t("Allow it? (y: yes, a: always, n: no)") : t("Allow it? (y/n)")} `, always ? ["y", "s", "a", "n"] : ["y", "s", "n"], signal);
    return { answer: answer === "a" ? "always" : answer === undefined || answer === "n" ? "no" : "once" };
  }

  /** Writes what the model says as it arrives, and ends the line. */
  private async written<T>(send: (show: (piece: string) => void) => Promise<T>): Promise<T> {
    let any = false;
    try {
      return await send((piece) => {
        any = true;
        this.terminal.write(piece);
      });
    } finally {
      if (any) {
        this.terminal.say();
      }
    }
  }

  private did({ name, arguments: args }: ToolCall): void {
    if (name !== "update_plan") {
      const about = ["path", "query", "command", "url", "folder"].map((key) => args[key]).find((value) => typeof value === "string") ?? "";
      this.terminal.note(`  - ${name} ${String(about).split("\n")[0].slice(0, 120)}`.trimEnd());
    }
  }

  private spent(tokens: number): void {
    if (tokens) {
      this.terminal.note(t("{0} tokens.", tokens));
    }
  }
}

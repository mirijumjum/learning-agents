// The two modes of the terminal and the desktop: "chat" answers about the project without changing it, and "code" does a task in a
// copy of the project and then asks whether to keep the changes.
import { checksIn } from "../agent/checks";
import { Outcome, runAgent } from "../core/agentLoop";
import { AgentTools } from "../core/agentTools";
import { findChecks, joinChecks } from "../core/check";
import { MAX_TEXT, conversationText, withContext } from "../core/context";
import type { Entry } from "../core/history";
import { describeCall } from "../core/describeCall";
import { environmentText } from "../core/environment";
import { t } from "../core/i18n";
import type { SourceFile, ToolCall } from "../core/models";
import { Answer, PermissionRequest, Permissions } from "../core/permissions";
import { hasPrivateKey, isSecret, repositoryFiles } from "../core/repository";
import { askWithTools } from "../core/toolLoop";
import { Toolbox } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";
import { projectName, readText, toFull } from "../core/workspace";
import { applyChanges } from "./apply";
import type { Connection } from "./connect";
import { Message, Option, Ui } from "./ui";

const TOOL_CHARS = 60_000;
const CHECK_CHARS = 12_000;
/** The usual ones of the extension. */
const MAX_ROUNDS = 60;
const MAX_TOKENS = 2_000_000;
/** What the files named in a message may add up to: the server and a small model have their limits. */
const MAX_NAMED = 60_000;

/** The files that can be named in a message. */
export async function namedFiles(root: string): Promise<string[]> {
  return (await repositoryFiles(root)).map((f) => f.path).filter((file) => !isSecret(file));
}

export class Session {
  /** `entries` is what was said before, and grows; `allowed`, what the developer allowed for good: until the program ends. */
  constructor(
    private readonly root: string, private readonly connection: Connection, private readonly ui: Ui,
    private readonly entries: Entry[] = [], private readonly allowed = new Set<string>(),
  ) {}

  /** Starts another conversation. */
  forget(): void {
    this.entries.length = 0;
  }

  async send({ mode, text }: Message, signal: AbortSignal): Promise<void> {
    if (text.length > MAX_TEXT) {
      throw new Error(t("The message is too long: {0} characters at most.", MAX_TEXT));
    }
    const question = withContext(text, [conversationText(this.entries, MAX_TEXT - text.length - 10)]);
    const files = await this.named(text);
    const answer = mode === "chat" ? await this.ask(question, files, signal) : await this.work(question, files, signal);
    const time = new Date().toISOString();
    this.entries.push({ id: "", time, role: "user", mode: mode === "chat" ? "ask" : "agent", text, files: files.map((f) => f.path) });
    this.entries.push({ id: "", time, role: "assistant", kind: "answer", text: answer });
    if (mode === "code") { // told apart for the model: it did it, it did not just say it
      this.entries.splice(-1, 1, { id: "", time, role: "assistant", kind: "agent", text: answer } as Entry);
    }
  }

  private async ask(question: string, files: SourceFile[], signal: AbortSignal): Promise<string> {
    const { root, ui, connection: { client, info } } = this;
    ui.working(t("Thinking about the answer…"));
    const box = new Toolbox(root, { read: async (name) => readText(toFull(root, name)), unsaved: () => [] });
    const tools = info.features?.includes("tools") ? {
      names: Object.keys(box.tools), limit: info.tool_chars ?? TOOL_CHARS,
      run: (call: ToolCall, limit: number) => box.run(call, limit, signal), onCall: (call: ToolCall) => this.did(call),
    } : undefined;
    const project = await projectName(root);
    const { reply, tokens } = await askWithTools((use) => this.written((show) => client.askStream({ question, files, project, ...use }, show, signal)), tools, signal);
    this.spent(tokens);
    return reply.answer;
  }

  private async work(question: string, files: SourceFile[], signal: AbortSignal): Promise<string> {
    const { root, ui, connection: { info } } = this;
    if (!info.features?.includes("agent")) {
      throw new Error(t("This server has no agent mode, so there is only chat."));
    }
    ui.working(t("Copying the project…"));
    const copy = await WorkCopy.create(root, [], [], signal);
    try {
      let answer: string;
      let failure: unknown;
      try {
        answer = await this.runTask(copy, question, files, signal);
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

  private async runTask(copy: WorkCopy, question: string, files: SourceFile[], signal: AbortSignal): Promise<string> {
    const { root, ui, connection: { client, info } } = this;
    ui.working(t("Working on the task…"));
    const parts = findChecks(copy.folder);
    const check = joinChecks(parts);
    const box = new Toolbox(copy.folder, { read: async (name) => copy.read(name), unsaved: () => [] });
    delete box.tools.git_history; // the copy has none
    const permissions = new Permissions("ask", (request, { always, risk }) => this.permit(request, always, risk, signal), this.allowed);
    const tools = new AgentTools(copy, box, permissions, {
      check, ...checksIn(copy, parts, false), changed: false,
      onPlan: (steps) => ui.plan(steps),
      onOutput: (_command, output) => ui.output(output?.trimEnd().split("\n").at(-1)),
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
    const request = { question, files, project: await projectName(root), environment: environmentText(check, "ask", undefined), external: [] };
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
        ui.error(t("It stopped before finishing: the task was too long."));
      }
      if (check && tools.checked?.result.exitCode !== 0 && (await copy.changes()).changes.length) {
        ui.error(t("The project's check has not passed with these changes."));
      }
      return done.text;
    } finally {
      tools.dispose();
    }
  }

  /** Shows the changes and, if the developer wants them, puts them in the project. Says what was done, for the model. */
  private async deliver(copy: WorkCopy, title: string | undefined): Promise<string> {
    const { root, ui } = this;
    const { changes, documents, skipped } = await copy.changes();
    ui.working(undefined); // now it is the developer's turn
    if (skipped.length) {
      ui.note(t("Not delivered, because they are not text or may hold secrets: {0}", skipped.join(", ")));
    }
    if (!changes.length && !documents.length) {
      ui.note(t("No changes."));
      return "Nothing changed in the project.";
    }
    if (title) {
      ui.say(title);
    }
    changes.forEach((change) => ui.change(change));
    documents.forEach((document) => ui.say(`${document.path} (${document.action})`));
    const count = changes.length + documents.length;
    const options = [{ key: "y", label: t("Apply") }, { key: "n", label: t("Discard") }];
    if (await ui.choose({ title: t("Apply the changes to {0} file(s)?", count), options }) !== "y") {
      ui.say(t("Discarded"));
      return "The developer discarded these changes: the files are as they were.";
    }
    const clashes = await applyChanges(root, changes, documents);
    if (clashes.length) {
      ui.error(t("Left as they are, because you changed the same meanwhile: {0}", clashes.join(", ")));
    }
    ui.say(t("Applied to {0} file(s).", count - clashes.length));
    return `The developer applied the changes${clashes.length ? `, except those of ${clashes.join(", ")}` : ""}.`;
  }

  /** The changes are only in the copy, and are shown at the end: the developer is asked for what runs or leaves this computer. */
  private async permit(request: PermissionRequest, always: boolean, risk: string | undefined, signal: AbortSignal): Promise<{ answer: Answer }> {
    if (request.kind === "edit") {
      return { answer: "once" };
    }
    const options: Option[] = [
      { key: "y", label: t("Allow") },
      ...(always ? [{ key: "a", label: t("Always, until you leave") }] : []),
      { key: "n", label: t("No") },
    ];
    const answer = await this.ui.choose({
      title: request.reason ? `${request.title}: ${request.reason}` : request.title, detail: request.detail, options,
      warning: risk && t("Look at it twice: it could affect things outside this project."),
    }, signal);
    return { answer: answer === "a" ? "always" : answer === "y" ? "once" : "no" };
  }

  /** The files named with "@", as they are now. Those that may hold secrets stay here. */
  private async named(text: string): Promise<SourceFile[]> {
    const names = new Set([...text.matchAll(/(?:^|\s)@(\S+)/g)].flatMap(([, name]) => [name, name.replace(/[.,;:!?)]+$/, "")]));
    const files: SourceFile[] = [];
    let room = Math.min(MAX_NAMED, this.connection.info.tool_chars ?? MAX_NAMED);
    for (const path of names.size ? (await namedFiles(this.root)).filter((file) => names.has(file)) : []) {
      const content = readText(toFull(this.root, path));
      if (content === undefined || hasPrivateKey(content) || content.length > room) {
        this.ui.note(t("{0} does not go with the message: it is not text, it is too large or it holds a key.", path));
        continue;
      }
      room -= content.length;
      files.push({ path, content });
    }
    return files;
  }

  private async written<T>(send: (show: (piece: string) => void) => Promise<T>): Promise<T> {
    try {
      return await send((piece) => this.ui.answer(piece));
    } finally {
      this.ui.answered();
    }
  }

  private did(call: ToolCall): void {
    if (call.name !== "update_plan") {
      this.ui.did(describeCall(call));
    }
  }

  private spent(tokens: number): void {
    if (tokens) {
      this.ui.note(t("{0} tokens.", tokens));
    }
  }
}

// The tools that act, for the agent mode: they change files of its copy of the project and run commands there. The
// server only passes on what the model asks for (ACTING in server/src/patolink/tools/catalog.py describes them to it).
import { Apps } from "./apps";
import { lookAtPage } from "./browser";
import { CheckResult, StartProgram, runCheck, startProgram } from "./check";
import { type Container, startInContainer } from "./container";
import { unifiedDiff } from "./lineDiff";
import { isDocument } from "./documents";
import { t } from "./i18n";
import { PermissionRequest, Permissions, safeEnvironment } from "./permissions";
import { failuresIn } from "./relatedTests";
import { isSecret } from "./repository";
import { Tool, ToolError, ToolResult, Toolbox, cleanPath, numberArg, required, textArg } from "./toolbox";
import { isInside, pageAddress, readPage } from "./webPage";
import type { WorkCopy } from "./workCopy";
import { matchLineEndings, normalize } from "./workspace";

const DEFAULT_MINUTES = 5;
const MAX_MINUTES = 15;
const MAX_DETAIL = 20_000;

export interface PlanStep {
  text: string;
  status: "pending" | "doing" | "done";
}

/** What the developer says about a plan: yes, maybe with changes, or what they want instead. */
export type PlanReply = { approved: true; steps: string[] } | { approved: false; comment: string };

export interface AgentToolsOptions {
  /** The command that checks the project, if there is one. */
  check: string | undefined;
  /** The copy already has changes that were never checked. */
  changed: boolean;
  onPlan(steps: PlanStep[]): void;
  /** Shows the plan and waits, when nothing may be done before the developer approves it. */
  approvePlan?(steps: string[], notes: string | undefined): Promise<PlanReply>;
  /** The output of the command that is running; undefined when it ends. */
  onOutput(command: string, output: string | undefined): void;
  /** The check of the projects that these files belong to, if there are several. Undefined: `check`. */
  checkOf?(changed: string[]): string | undefined;
  /** The same, only with the tests of these files. Undefined: it has to be the whole one. */
  narrow?(changed: string[]): Promise<string | undefined>;
  /** The command that runs only some tests: those of these files, those with this name, or both. Undefined: it is not known how. */
  only?(files: string[], name: string): string | undefined;
  /** The model sees images: a page it looks at goes with its screenshot. */
  screenshots?: boolean;
  /** Where its commands run. Undefined: in this computer, as the developer. */
  container?: Container;
  /** A bug is fixed with a test that shows it. */
  proves?: boolean;
  /** To read web pages, in the tests. */
  fetch?: typeof fetch;
}

/** The last time the project's check ran, and on which state of the copy. */
interface Checked {
  state: string;
  result: CheckResult;
}

/** A test that shows a bug: it fails with the project as it was, and passes with the changes. */
interface Proof {
  tests: string[];
  command: string;
  /** The copy it was tried on. */
  state: string;
  proven: boolean;
}

export class AgentTools {
  /** The last test of a fix. */
  proof: Proof | undefined;
  private readonly apps: Apps;
  private readonly startProgram: StartProgram;
  checked: Checked | undefined;
  /** The developer does not want the check to run. */
  checkRefused = false;
  /** The state of the copy where the related tests passed, but not all of them were tried. */
  private relatedPassed = "";
  /** It says it has finished: the whole check counts now. */
  finishing = false;
  /** Something ran or changed since this was last set to false. */
  touched = false;
  private planPending: boolean;
  private readonly start: Promise<string>;

  constructor(
    private readonly copy: WorkCopy,
    private readonly box: Toolbox,
    private readonly permissions: Permissions,
    private readonly options: AgentToolsOptions,
  ) {
    this.planPending = Boolean(options.approvePlan);
    this.startProgram = options.container ? startInContainer(options.container, copy.sources) : startProgram;
    this.apps = new Apps(undefined, undefined, this.startProgram, Boolean(options.container));
    this.start = options.changed ? Promise.resolve("") : copy.state();
    this.start.catch(() => undefined); // told when it is needed
    Object.assign(box.tools, {
      edit_file: (args) => this.edit(args),
      write_file: (args) => this.write(args),
      delete_file: (args) => this.remove(args),
      run_command: (args, limit, signal) => this.command(args, limit, signal),
      read_page: (args, limit, signal) => this.page(args, limit, signal),
      start_app: (args, _limit, signal) => this.startApp(args, signal),
      call_app: (args, limit, signal) => this.callApp(args, limit, signal),
      look_at_page: (args, limit, signal) => this.look(args, limit, signal),
      app_output: async (args) => this.apps.output(textArg(args, "id")),
      stop_app: async (args) => this.apps.stop(textArg(args, "id")),
      update_plan: async (args) => this.plan(args),
      ...(options.approvePlan && { propose_plan: (args) => this.propose(args) } satisfies Record<string, Tool>),
      ...(options.proves && { prove_fix: (args, limit, signal) => this.prove(args, limit, signal) } satisfies Record<string, Tool>),
      ...(options.check && { run_check: (_args, limit, signal) => this.check(limit, signal) } satisfies Record<string, Tool>),
      ...(options.check && options.only && { run_tests: (args, limit, signal) => this.tests(args, limit, signal) } satisfies Record<string, Tool>),
    } satisfies Record<string, Tool>);
  }

  /** Nothing may be changed yet: the developer has not approved a plan. */
  get planning(): boolean {
    return this.planPending;
  }

  /** Something changed and the check has not run since: it is time to try it. */
  async needsCheck(): Promise<boolean> {
    if (!this.options.check || this.checkRefused) {
      return false;
    }
    const now = await this.copy.state();
    return now !== (await this.start) && now !== this.checked?.state;
  }

  /** The fix was shown to work, but something has changed since. */
  async needsProof(): Promise<boolean> {
    return this.proof !== undefined && this.proof.state !== (await this.copy.state());
  }

  /** What it started is stopped. */
  dispose(): void {
    this.apps.dispose();
  }

  async allow(request: PermissionRequest): Promise<void> {
    if (this.planPending && !request.chosen && request.kind !== "note" && request.kind !== "page") {
      throw new ToolError("Not yet: show your plan with propose_plan first. The developer has to approve it.");
    }
    const refusal = await this.permissions.refusal(request);
    if (refusal) {
      throw new ToolError(refusal);
    }
  }

  /** Changes a file of the copy, if the developer lets it. `after` undefined deletes it. */
  async change(relative: string, before: string | undefined, after: string | undefined): Promise<string> {
    const title = before === undefined ? t("Create {0}", relative) : after === undefined ? t("Delete {0}", relative) : t("Change {0}", relative);
    await this.allow({ kind: "edit", key: relative, title, detail: unifiedDiff(relative, before, after).slice(0, MAX_DETAIL) });
    if (after === undefined) {
      this.copy.remove(relative);
    } else {
      this.copy.write(relative, after);
    }
    this.touched = true;
    this.box.forget();
    return after === undefined ? `Deleted ${relative}.` : `Written ${relative}.`;
  }

  /** The path as the copy has it. Secrets and the project guide are out of reach, new files included. */
  target(args: Record<string, unknown>): string {
    const relative = cleanPath(required(args, "path"));
    if (isSecret(relative)) {
      throw new ToolError(`${relative} cannot be changed: it may hold secrets.`);
    }
    this.copy.full(relative);
    return relative;
  }

  private async existing(args: Record<string, unknown>): Promise<{ relative: string; before: string }> {
    this.target(args);
    const relative = await this.box.resolve(required(args, "path"));
    return { relative, before: this.copy.read(relative) ?? "" };
  }

  private async edit(args: Record<string, unknown>): Promise<string> {
    const { relative, before } = await this.existing(args);
    const text = normalize(before);
    const wanted = typeof args.old_text === "string" ? normalize(args.old_text) : "";
    if (!wanted || typeof args.new_text !== "string") {
      throw new ToolError('"old_text" and "new_text" are needed.');
    }
    const count = text.split(wanted).length - 1;
    if (count !== 1) {
      throw new ToolError(count ? `old_text appears ${count} times in ${relative}: include more lines around it.` : `old_text is not in ${relative}. Read the file again and copy it exactly.`);
    }
    const at = text.indexOf(wanted);
    const after = text.slice(0, at) + normalize(args.new_text) + text.slice(at + wanted.length);
    return after === text ? "Nothing changes." : this.change(relative, before, matchLineEndings(after, before));
  }

  private async write(args: Record<string, unknown>): Promise<string> {
    if (typeof args.content !== "string") {
      throw new ToolError('"content" is missing.');
    }
    let relative = this.target(args);
    if (isDocument(relative)) {
      throw new ToolError(`${relative} is not a text file: make it with a program, with run_command.`);
    }
    relative = (await this.box.paths()).get(relative.toLowerCase()) ?? relative;
    const before = this.copy.read(relative);
    return before !== undefined && normalize(before) === normalize(args.content) ? "Nothing changes." : this.change(relative, before, args.content);
  }

  private async remove(args: Record<string, unknown>): Promise<string> {
    const { relative, before } = await this.existing(args);
    return this.change(relative, before, undefined);
  }

  private async command(args: Record<string, unknown>, limit: number, signal: AbortSignal): Promise<string> {
    const command = required(args, "command");
    const minutes = Math.min(numberArg(args, "minutes") ?? DEFAULT_MINUTES, MAX_MINUTES);
    await this.allow({ kind: "command", key: command, title: t("Run a command"), reason: textArg(args, "reason"), detail: command });
    return resultText(await this.execute(command, minutes, signal), limit);
  }

  private async page(args: Record<string, unknown>, limit: number, signal: AbortSignal): Promise<string> {
    const url = pageAddress(required(args, "url"));
    await this.allow({ kind: "page", key: url.host, title: t("Read a web page of {0}", url.host), reason: textArg(args, "reason"), detail: url.href, risk: isInside(url) ? "it is inside the developer's computer or network" : undefined });
    return readPage(url, numberArg(args, "part") ?? 1, limit, signal, this.options.fetch);
  }

  private get environment(): NodeJS.ProcessEnv {
    return { ...safeEnvironment(process.env), ...this.copy.environment };
  }

  private async startApp(args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const command = required(args, "command");
    if (this.options.container?.network === false && numberArg(args, "port") !== undefined) {
      throw new ToolError("commands run in a container without network, so an application cannot be called from outside. Start it and call it in the same command, with run_command.");
    }
    await this.allow({ kind: "command", key: command, title: t("Start the application, to try it"), reason: textArg(args, "reason"), detail: command });
    this.touched = true;
    return this.apps.start(command, numberArg(args, "port"), this.copy.folder, this.environment, signal);
  }

  private callApp(args: Record<string, unknown>, limit: number, signal: AbortSignal): Promise<string> {
    const headers = args.headers && typeof args.headers === "object" ? Object.fromEntries(Object.entries(args.headers).map(([name, value]) => [name, String(value)])) : {};
    const body = args.body === undefined || typeof args.body === "string" ? args.body : JSON.stringify(args.body);
    return this.apps.call({ url: required(args, "url"), method: textArg(args, "method")?.toUpperCase(), headers, body }, limit, signal);
  }

  private async prove(args: Record<string, unknown>, limit: number, signal: AbortSignal): Promise<string> {
    const command = required(args, "command");
    const names = (Array.isArray(args.tests) ? args.tests : []).map(String).filter((name) => name.trim());
    if (!names.length) {
      throw new ToolError('"tests" is missing.');
    }
    const tests: string[] = [];
    for (const name of names) {
      tests.push(await this.box.resolve(name));
    }
    await this.allow({ kind: "command", key: command, title: t("Run the test of the fix, without it and with it"), reason: tests.join(", "), detail: command });
    return this.tryProof(tests, command, limit, signal);
  }

  /** Runs again a proof that the developer allowed, on what the copy has now. */
  proveAgain(limit: number, signal: AbortSignal): Promise<string> {
    return this.tryProof(this.proof!.tests, this.proof!.command, limit, signal);
  }

  private async tryProof(tests: string[], command: string, limit: number, signal: AbortSignal): Promise<string> {
    const before = await this.copy.asItWas(tests, signal);
    let without: CheckResult;
    try {
      without = await this.execute(command, MAX_MINUTES, signal, before);
    } finally {
      before.dispose();
    }
    const result = await this.execute(command, MAX_MINUTES, signal);
    const proven = without.exitCode !== 0 && result.exitCode === 0;
    this.proof = { tests, command, state: await this.copy.state(), proven };
    const room = Math.floor((limit - 300) / 2);
    return [
      without.exitCode === 0 ? "NOT PROVEN: the test also passes without your fix, so it does not show the bug."
        : proven ? "The test fails without your fix and passes with it. See below that it fails because of the bug, and not for another reason."
          : "NOT PROVEN: the test still fails with your changes.",
      `--- Without your changes ---\n${resultText(without, room)}`,
      `--- With your changes ---\n${resultText(result, room)}`,
    ].join("\n\n");
  }

  /** Runs the related tests while it works, and all of them when it finishes or if it asks again. */
  async check(limit: number, signal: AbortSignal): Promise<string> {
    const changed = (await this.copy.changes()).changes.map((c) => c.path);
    const related = this.finishing || (await this.copy.state()) === this.relatedPassed ? undefined : await this.options.narrow?.(changed);
    const command = related ?? this.options.checkOf?.(changed) ?? this.options.check!;
    try {
      await this.allow({ kind: "command", key: this.options.check!, title: t("Run the project's check"), detail: command, chosen: true });
    } catch (error) {
      this.checkRefused = true;
      throw error;
    }
    const result = await this.execute(command, MAX_MINUTES, signal);
    if (related) {
      const passed = result.exitCode === 0;
      this.relatedPassed = passed ? await this.copy.state() : "";
      const note = passed ? "Only the tests of what you changed ran. All of them run by themselves when you finish: you do not need to ask for it." : "Only the tests of what you changed ran.";
      return `${note} (${related})\n${resultText(result, limit - note.length - related.length - 4)}`;
    }
    this.checked = { state: await this.copy.state(), result };
    return resultText(result, limit);
  }

  /** Only some tests, chosen by the model. They say nothing about the whole: that is for the check. */
  private async tests(args: Record<string, unknown>, limit: number, signal: AbortSignal): Promise<string> {
    const files: string[] = [];
    for (const name of (Array.isArray(args.files) ? args.files : []).map(String).filter((f) => f.trim())) {
      files.push(await this.box.resolve(name));
    }
    const name = textArg(args, "name") ?? "";
    if (!files.length && !name) {
      throw new ToolError('"files" or "name" is needed. To run them all, use run_check.');
    }
    const command = this.options.only!(files, name);
    if (!command) {
      throw new ToolError(`it is not known how to run only those tests with "${this.options.check}": use run_check, or run_command.`);
    }
    // It is the developer's own check, with less to run: the same permission.
    await this.allow({ kind: "command", key: this.options.check!, title: t("Run some of the project's tests"), detail: command, chosen: true });
    const head = `${command}\n`;
    return head + resultText(await this.execute(command, MAX_MINUTES, signal), limit - head.length);
  }

  private look(args: Record<string, unknown>, limit: number, signal: AbortSignal): Promise<ToolResult> {
    const { address } = this.apps.reach(required(args, "url"));
    return lookAtPage({ url: address.href, phone: args.phone === true, screenshot: Boolean(this.options.screenshots), mine: (url) => this.apps.isMine(url) }, limit, signal);
  }

  private async execute(command: string, minutes: number, signal: AbortSignal, copy = this.copy): Promise<CheckResult> {
    const env = { ...safeEnvironment(process.env), ...copy.environment };
    try {
      this.options.onOutput(command, "");
      return await runCheck(command, copy.folder, signal, minutes * 60_000, env, (output) => this.options.onOutput(command, output), this.startProgram);
    } finally {
      this.touched = true;
      this.options.onOutput(command, undefined);
      this.box.forget();
    }
  }

  private async propose(args: Record<string, unknown>): Promise<string> {
    const steps = (Array.isArray(args.steps) ? args.steps : []).map((step) => String(step).trim()).filter(Boolean).slice(0, 20);
    if (!steps.length) {
      throw new ToolError('"steps" is missing.');
    }
    const reply = await this.options.approvePlan!(steps, textArg(args, "notes"));
    if (!reply.approved) {
      this.planPending = true;
      return `The developer wants another plan.${reply.comment ? ` They say: ${reply.comment}` : ""} Show the new one with propose_plan.`;
    }
    this.planPending = false;
    this.options.onPlan(reply.steps.map((text) => ({ text, status: "pending" })));
    const same = reply.steps.join("\n") === steps.join("\n");
    return `${same ? "The developer approves the plan." : "The developer approves the plan with changes. Follow it like this:"}\n${reply.steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}`;
  }

  private plan(args: Record<string, unknown>): string {
    const steps = (Array.isArray(args.steps) ? args.steps : []).flatMap((raw: unknown): PlanStep[] => {
      const { text, status } = (raw ?? {}) as Partial<PlanStep>;
      return typeof text === "string" && text.trim() ? [{ text: text.trim().slice(0, 200), status: status === "doing" || status === "done" ? status : "pending" }] : [];
    });
    if (!steps.length) {
      throw new ToolError('"steps" is missing.');
    }
    this.options.onPlan(steps.slice(0, 20));
    return "Shown.";
  }
}

/** The end of the output: that is where the errors usually are. */
function resultText({ exitCode, output }: CheckResult, limit: number): string {
  const failures = exitCode === 0 ? [] : failuresIn(output);
  const list = failures.length ? `\nTests that fail:\n${failures.map((name) => `- ${name}`).join("\n")}\nOutput:` : "";
  const head = exitCode === 0 ? "It worked (exit code 0)." : `It failed (exit code ${exitCode}).${list.slice(0, Math.max(0, limit / 2))}`;
  const room = Math.max(0, limit - head.length - 40);
  return `${head}\n${output.length > room ? `…${output.slice(-room)}` : output || "(no output)"}`;
}

interface TextEdit {
  start: { line: number; character: number };
  end: { line: number; character: number };
  text: string;
}

/** Applies the edits of a language extension to a text (positions from 0, as in VS Code). */
export function applyTextEdits(content: string, edits: TextEdit[]): string {
  const starts = [0];
  for (const match of content.matchAll(/\r\n|\n/g)) {
    starts.push(match.index + match[0].length);
  }
  const offset = ({ line, character }: TextEdit["start"]) => (line >= starts.length ? content.length : starts[line] + character);
  let result = content;
  for (const edit of [...edits].sort((a, b) => offset(b.start) - offset(a.start))) {
    result = result.slice(0, offset(edit.start)) + edit.text + result.slice(offset(edit.end));
  }
  return result;
}

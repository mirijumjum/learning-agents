// The agent mode inside VS Code: it gives the model a copy of the project and the tools to work in it, asks the
// developer for permission, and returns what changed. The controller shows it as any other proposal.
import * as path from "node:path";
import * as vscode from "vscode";
import type { ReadContext } from "./contextFiles";
import { type ProjectPart, filesIn, findChecks, joinChecks, partsWith } from "./core/check";
import { type Container, checkContainer, containerText } from "./core/container";
import { AgentTools, AgentToolsOptions, PlanReply, PlanStep, applyTextEdits } from "./core/agentTools";
import { Finished, Memory, runAgent } from "./core/agentLoop";
import { addPoint, runAt } from "./core/checkpoints";
import { selfReviewText } from "./core/context";
import { levelOf } from "./core/effort";
import { DoneTask, Estimate, addDone, estimate } from "./core/estimate";
import type { Entry } from "./core/history";
import { t } from "./core/i18n";
import { unifiedDiff } from "./core/lineDiff";
import { ExternalTool, McpServer, McpSettings, describeMcp, externalTools, isAllowed } from "./core/mcp";
import { Part, modelFor } from "./core/modelParts";
import type { Finding, ModelTier, ServerInfo, SourceFile, ToolCall, ToolStep } from "./core/models";
import { addProjectNote } from "./core/notes";
import { Autonomy, PermissionRequest, Permissions } from "./core/permissions";
import type { FileStore, SavedRun } from "./core/savedRuns";
import { CancelledError, DevFactoryApi } from "./core/serverClient";
import { narrowCheck, relatedTests } from "./core/relatedTests";
import { DocumentChange, readBytes, sameBytes } from "./core/documents";
import { AgentReport, Work, checksOf, notesOf, reportOf } from "./core/report";
import { repositoryFiles } from "./core/repository";
import { partsOf, shareWork } from "./core/sharedWork";
import { Tool, ToolError, Toolbox, numberArg, required, textArg } from "./core/toolbox";
import { askWithTools } from "./core/toolLoop";
import { WorkChange, WorkCopy, mergeChanges } from "./core/workCopy";
import { git, projectName, toFull } from "./core/workspace";
import { openDocument, readProject } from "./editorOps";
import { Host, Prompt, Task, describe, settings } from "./host";
import { describeCall, projectTools, unsavedFiles } from "./projectTools";

const ALLOWED_KEY = "devfactory.agentAllowed";
/** What the tasks done in this project took. */
const DONE_KEY = "devfactory.agentDone";
const MAX_HELPERS = 4;
const HELPERS_AT_ONCE = 2;
const MAX_ACTIVITY = 200;
/** How long a language extension may take to look at a changed file. */
const PROBLEMS_MS = 6000;
const QUIET_MS = 1200;
const RENAME_TRIES = 6;
const RENAME_WAIT_MS = 2000;
/** Tells the model that the steps it sees are of an earlier time. */
const GOES_ON = "(This task stopped half way and the developer now wants you to go on with it. The steps below are what you had done. They may have changed files since, or kept only part of your changes: read a file again before changing it.)";
/** More than this is not read well by a reviewer, and may not fit in the model. */
const MAX_REVIEW_CHARS = 200_000;

/** Tells the model that what it did after the steps it sees is gone. */
const goesBack = (text: string) => `(The developer has gone back to this moment of your work: what you did after the steps below no longer exists. From here they want something else: ${text})`;

/** What is not text is not kept between one time and the next. */
const madeAgain = (names: string[]) => `(These files that you had made or changed are not text and are now as they were before your work: ${names.join(", ")}. If they are still needed, make them again.)`;

/** What the agent leaves: the changes for the developer to decide, and how sure they can be of them. */
export interface AgentResult {
  summary: string;
  /** The files as the developer has them now, and as the agent leaves them. */
  files: SourceFile[];
  changes: Array<{ path: string; content: string | undefined }>;
  /** What it leaves that is not text, over what the developer has now. */
  documents: DocumentChange[];
  /** The check passes. Without one, nothing says that it works: the developer decides. */
  sound: boolean;
  tokens: number;
  /** It stopped half way: there may be changes all the same. */
  failure: unknown;
  report?: AgentReport;
}

/** What the agent starts from: a new message, or a run that stopped. */
interface Start {
  root: string;
  task: string;
  question: string;
  files: SourceFile[];
  selection?: SavedRun["selection"];
  guide?: string;
  active?: string;
  /** Changes it goes on from: of this chat, still to be decided, or its own of an earlier time. */
  proposed: Wanted[];
  steps: ToolStep[];
  /** What it had changed, by those steps. */
  changes: SavedRun["changes"];
  plan: PlanStep[];
  approved: boolean;
  back?: SavedRun["back"];
  memory?: Memory;
  unread?: string[];
}

/** A file as somebody wants it; undefined deletes it. */
interface Wanted {
  path: string;
  content: string | undefined;
  /** If it is not text. */
  bytes?: Buffer;
}

/** What the parts of one task share. */
interface Job {
  client: DevFactoryApi;
  info: ServerInfo;
  root: string;
  project: string;
  guide: string | undefined;
  /** The command that checks the project. */
  check: string | undefined;
  /** The projects that it checks. */
  parts: ProjectPart[];
  /** Where the commands run. Undefined: in this computer. */
  container: Container | undefined;
  /** What the model has to know about where it works. */
  environment: string;
  permissions: Permissions;
  task: Task;
  /** The model for a part of the work. Undefined: the one the developer chose. */
  model(part: Part): ModelTier | undefined;
  /** Shows what is being done. */
  did(what: string): void;
  spent(tokens: number): void;
  /** Tokens of the whole task, with those of its helpers. */
  used(): number;
}

/** The tools of a helper that writes. */
const HELPER_TOOLS = ["list_files", "search_code", "read_file", "git_history", "git_changes", "edit_file", "write_file", "delete_file", "run_check"];

type AgentEntry = Extract<Entry, { kind: "agent" }>;

export class Agent {
  constructor(
    private readonly host: Host,
    private readonly memory: vscode.Memento,
    /** What each run was doing, to go on if it stops. */
    private readonly runs: FileStore<SavedRun>,
    /** Those that finished, to go back to one of their steps. */
    private readonly finished: FileStore<SavedRun>,
  ) {}

  /** How to say something to the tasks that are being done, by their chat. */
  private readonly listening = new Map<string, (text: string) => void>();

  /** Whether the task of a chat can be told something while it is done. */
  listens(thread: string): boolean {
    return this.listening.has(thread);
  }

  /** The developer says something to the agent while it works: it reads it before its next step. */
  tell(thread: string, text: string): void {
    this.listening.get(thread)?.(text);
  }

  /** Told when a task has its copy of the project: the developer's files are free again. */
  copied: (thread: string) => void = () => undefined;

  private get done(): DoneTask[] {
    return this.memory.get<DoneTask[]>(DONE_KEY, []);
  }

  /** What a task usually takes in this project, with how much the agent puts into it now. */
  estimate(): Estimate | undefined {
    return estimate(this.done, levelOf(settings(), []));
  }

  /** Forgets what was allowed for good in this project. */
  async forgetPermissions(): Promise<void> {
    await this.memory.update(ALLOWED_KEY, undefined);
  }

  /** What a message of the agent was doing when it stopped, if it can go on. */
  stopped(entryId: string): SavedRun | undefined {
    return this.runs.has(entryId) ? this.runs.load(entryId) : undefined;
  }

  canResume(entryId: string): boolean {
    return this.runs.has(entryId);
  }

  forgetRuns(): void {
    this.runs.clear();
    this.finished.clear();
  }

  /** Whether a message of the agent can go back to one of its steps. */
  canGoBack(entryId: string): boolean {
    return this.runs.has(entryId) || this.finished.has(entryId);
  }

  /** The task of a message as it was at one of its steps. */
  at(entryId: string, index: number): SavedRun | undefined {
    const run = (this.runs.has(entryId) ? this.runs : this.finished).load(entryId);
    return run && runAt(run, index);
  }

  start(client: DevFactoryApi, info: ServerInfo, task: Task, { text, full, context, guide }: { text: string; full: string; context: ReadContext; guide: string | undefined }, proposed: Wanted[]): Promise<AgentResult> {
    const { root, files, selection, active } = context;
    return this.run(client, info, task, { root, task: text, question: full, files, selection, guide, active, proposed, steps: [], changes: [], plan: [], approved: false });
  }

  /**
   * Goes on with a task that stopped, or from one of its steps if `other` says what to do instead. `undecided` are its
   * changes still to be decided in the chat; undefined if the chat no longer has them (VS Code was closed), and then
   * those it had saved are used.
   */
  async resume(client: DevFactoryApi, info: ServerInfo, task: Task, saved: SavedRun, undecided: Wanted[] | undefined, other?: string): Promise<AgentResult> {
    const { root, steps, plan, approved, selection, guide, active, back, memory, unread } = saved;
    const read = await Promise.all(saved.files.map(async (name) => ({ path: name, content: await readProject(vscode.Uri.file(toFull(root, name))) })));
    const files = read.filter((f): f is SourceFile => f.content !== undefined);
    const proposed = undecided ?? await Promise.all(saved.changes.map(async (change) => {
      const current = await readProject(vscode.Uri.file(toFull(root, change.path)));
      return { path: change.path, content: (await mergeWith(current, change)).content };
    }));
    const question = `${saved.question.replace(GOES_ON, "").trimEnd()}\n\n${other === undefined ? GOES_ON : goesBack(other)}${!undecided && saved.documents?.length ? `\n\n${madeAgain(saved.documents)}` : ""}`;
    return this.run(client, info, task, { root, task: saved.task, question, files, selection, guide, active, proposed, steps, changes: saved.changes, plan, approved, back, memory, unread });
  }

  /** It went on in another message. */
  forget(entryId: string): void {
    this.runs.remove(entryId);
  }

  private async run(client: DevFactoryApi, info: ServerInfo, task: Task, start: Start): Promise<AgentResult> {
    const { root } = start;
    const { signal } = task;
    const started = settings();
    const { agentPermissions: autonomy, checkCommand, agentMaxRounds, agentMaxTokens, agentPlan, agentReview, agentTestFirst, agentRelatedTests, agentHelpers, agentMixModels, agentModel, agentContainer: container } = started;
    const windows = process.platform === "win32";
    const began = Date.now();
    const said = (start.unread ?? []).map((what) => ({ text: what, read: false }));
    const entry = task.reply({ role: "assistant", kind: "agent", text: "", streaming: true, looked: [t("Copying the project…")], plan: start.plan, said });
    const show = (change: Partial<AgentEntry>) => {
      this.host.history.update(entry.id, change as Partial<Entry>, false);
      this.host.notifySoon();
    };
    const end = (change: Partial<AgentEntry>) => this.host.history.update(entry.id, { ...change, streaming: false, live: undefined } as Partial<Entry>);
    const activity: string[] = [];
    const did = (what: string) => {
      activity.push(what);
      show({ looked: activity.slice(-MAX_ACTIVITY) });
    };
    const state: SavedRun = {
      root, task: start.task, question: start.question, files: start.files.map((f) => f.path), selection: start.selection, guide: start.guide, active: start.active,
      steps: start.steps, changes: start.changes, plan: start.plan, approved: start.approved, back: start.back ?? { points: [], texts: {} },
      memory: start.memory, unread: start.unread,
    };
    const unread = () => said.filter((s) => !s.read).map((s) => s.text);
    this.listening.set(task.thread, (what) => {
      said.push({ text: what, read: false });
      state.unread = unread();
      if (this.runs.has(entry.id)) {
        this.runs.save(entry.id, state);
      }
      show({ said });
    });
    const points = () => state.back!.points.map((p) => p.label);
    if (start.steps.length) {
      this.runs.save(entry.id, state); // it can go on again even if it stops at once
    }
    let copy: WorkCopy | undefined;
    let tools: AgentTools | undefined;
    let servers: McpServer[] = [];
    let text = "";
    let tokens = 0;
    let reviewed: Work["review"];
    const spent = (more: number) => {
      tokens += more;
      task.spent(more);
      show({ tokens });
    };
    try {
      if (container) {
        await checkContainer(container, signal);
      }
      copy = await WorkCopy.create(root, unsavedFiles(root), start.proposed, signal, undefined, !(container && windows)); // those of Windows are of no use in Linux
      this.copied(task.thread);
      const parts = checkCommand ? [{ folder: "", command: checkCommand }] : findChecks(copy.folder, windows && !container);
      const check = joinChecks(parts);
      const environment = environmentText(check, autonomy, container && containerText(container, copy.folder, windows, copy.linked.length > 0));
      servers = await this.connect(info.mcp_allowed ?? ["*"], did, signal);
      const external = externalTools(servers);
      const box = this.toolbox(root, copy);
      const project = await projectName(root);
      const chooses = info.features?.includes("model_choice");
      const job: Job = {
        client, info, root, project, guide: start.guide, check, parts, container, environment, permissions: this.permissions(autonomy, task), task, did, spent,
        model: (part) => (!chooses ? undefined : agentMixModels ? modelFor(part, agentModel) : agentModel), used: () => tokens,
      };
      const setPlan = (plan: PlanStep[]) => {
        state.plan = plan;
        show({ plan });
      };
      const acting = tools = new AgentTools(copy, box, job.permissions, {
        check, ...checksIn(copy, parts, agentRelatedTests), proves: agentTestFirst, changed: start.proposed.length > 0, container, onPlan: setPlan,
        onOutput: (command, output) => show({ live: output === undefined ? undefined : { command, output } }),
        ...(agentPlan && autonomy === "ask" && !start.approved && info.features?.includes("agent_plan") && {
          approvePlan: async (steps, notes) => {
            const reply = await this.approvePlan(task, steps, notes);
            state.approved = reply.approved;
            return reply;
          },
        }),
      });
      this.addEditorTools(box, tools, copy, job);
      if (agentHelpers) {
        box.tools.share_work = (args) => this.share(acting, box, copy!, args, job, agentMaxRounds, agentMaxTokens);
      }
      for (const [name, { server, tool }] of external) {
        box.tools[name] = async (args) => {
          await acting.allow({ kind: "external", key: `${server.name}/${tool}`, title: t("Use {0} of {1}", tool, server.name), detail: JSON.stringify(args, null, 2) });
          return server.call(tool, args, signal);
        };
      }
      const request = {
        question: start.question, files: start.files, selection: start.selection, guide: start.guide, project,
        environment, external: [...external.values()].map((e): ExternalTool => e.described),
      };
      const run = (call: ToolCall, limit: number) => {
        if (call.name !== "update_plan" && call.name !== "propose_plan") {
          did(external.has(call.name) ? t("Used {0}", call.name.replace("__", " · ")) : describeCall(call));
        }
        return box.run(call, limit, signal);
      };
      const done = await runAgent({
        send: (use) => {
          text = "";
          show({ text });
          return client.agentStream({ ...request, model: job.model(acting.planning ? "plan" : "work"), ...use }, (piece) => {
            text += piece;
            show({ text });
          }, signal);
        },
        run,
        verify: async () => {
          if (await acting.needsCheck()) {
            const call: ToolCall = { id: `check-${activity.length}`, name: "run_check", arguments: {} };
            acting.finishing = true;
            const { text: found } = await run(call, 12_000).finally(() => (acting.finishing = false));
            if (acting.checked?.result.exitCode !== 0 && !acting.checkRefused) {
              return { call, text: found };
            } // It passes, or the developer does not want it to run: nothing to go on from.
          }
          if (await acting.needsProof()) {
            did(t("Trying again the test of the fix"));
            const found = await acting.proveAgain(12_000, signal);
            const { tests, command, proven } = acting.proof!;
            return proven ? undefined : { call: { id: `proof-${activity.length}`, name: "prove_fix", arguments: { tests, command } }, text: found };
          }
          return undefined;
        },
        news: () => {
          const texts = unread();
          if (!texts.length) {
            return undefined;
          }
          said.forEach((s) => (s.read = true));
          state.unread = [];
          show({ said });
          return `The developer writes to you while you work:\n${texts.join("\n\n")}`;
        },
        ...(info.features?.includes("agent_summary") && {
          summarize: (steps) => {
            did(t("Summing up what it has done, to make room"));
            return client.summarize({ question: start.question, steps, project }, signal);
          },
        }),
        review: async () => {
          if (!agentReview || state.reviewed) {
            return undefined;
          }
          const findings = await this.review(copy!, start.task, job);
          state.reviewed = true;
          reviewed = findings?.length ?? "failed";
          if (!findings) {
            return undefined;
          }
          return findings.length ? { call: { id: `review-${activity.length}`, name: "review_changes", arguments: {} }, text: selfReviewText(findings) } : undefined;
        },
        names: Object.keys(box.tools).filter((name) => !external.has(name)),
        limit: info.tool_chars ?? 60_000, maxRounds: agentMaxRounds, maxTokens: agentMaxTokens, signal,
        steps: start.steps, memory: start.memory, used: job.used,
        onStep: async (steps, memory) => {
          state.steps = [...steps];
          state.memory = memory;
          if (acting.touched || (start.proposed.length && !state.changes.length)) {
            acting.touched = false;
            const { changes, documents } = await copy!.changes();
            state.documents = documents.map((d) => d.path);
            if (!state.back!.points.length && changes.length) {
              addPoint(state.back!, t("Before changing anything"), steps.length - 1, start.plan.length ? start.plan : state.plan, state.changes);
            }
            state.changes = changes;
            addPoint(state.back!, activity.at(-1) ?? "", steps.length, state.plan, changes);
          }
          this.runs.save(entry.id, state);
        },
        onTokens: spent,
      });
      const sound = tools.checked?.result.exitCode === 0 && !(await tools.needsCheck()) && tools.proof?.proven !== false;
      const result = await this.collect(root, copy, { summary: "", sound: sound && !done.stopped, tokens, failure: undefined }, {
        check: { command: tools.checked?.result.command ?? check, exitCode: tools.checked?.result.exitCode, refused: Boolean(tools.checkRefused) }, proof: tools.proof, review: reviewed,
      });
      if (!done.stopped) {
        this.runs.remove(entry.id); // finished: nothing to go on with
        if (points().length) {
          this.finished.save(entry.id, state);
        }
      }
      end({ text: endText(done), tokens, points: points(), report: result.report });
      if (!done.stopped && !start.steps.length && tokens) { // one that went on did only a part here
        void this.memory.update(DONE_KEY, addDone(this.done, { level: levelOf(started, []), tokens, seconds: (Date.now() - began) / 1000 }));
      }
      return result;
    } catch (error) {
      end({ text, tokens, points: points() });
      // What it had done is not lost: the developer decides.
      const failure = signal.aborted ? new CancelledError() : error;
      const left = copy && (await this.collect(root, copy, { summary: t("Not finished: this is what was done so far."), sound: false, tokens, failure }).catch(() => undefined));
      if (!left?.files.length && !left?.changes.length && !left?.documents.length) {
        throw failure;
      }
      return left;
    } finally {
      this.listening.delete(task.thread);
      tools?.dispose();
      servers.forEach((server) => server.close());
      copy?.dispose();
      task.say(this.host.isDemo ? "" : t("{0} tokens.", tokens));
    }
  }

  /** Another look at what it changed, by a model that has not seen the work. Undefined: there was nothing to look at, or it could not. */
  private async review(copy: WorkCopy, request: string, { client, project, model, did, spent, task: { signal } }: Job): Promise<Finding[] | undefined> {
    const diff = (await copy.changes()).changes.map((c) => unifiedDiff(c.path, c.before, c.after)).join("");
    if (!diff) {
      return undefined;
    }
    did(t("Reviewing its own changes"));
    try {
      if (diff.length > MAX_REVIEW_CHARS) {
        throw new Error(t("there are too many"));
      }
      const { findings, tokens } = await client.review({ diff, request: request.slice(0, 10_000), files: [], project, activity: "helper", model: model("review") }, signal);
      spent(tokens);
      return findings.filter((f) => f.severity !== "info");
    } catch (error) {
      signal.throwIfAborted();
      did(t("It could not review its changes: {0}", describe(error)));
      return undefined;
    }
  }

  /** Shows the plan before anything is changed: the developer can correct it, or ask for another. */
  private async approvePlan(task: Task, steps: string[], notes: string | undefined): Promise<PlanReply> {
    const { value, text } = await task.prompt({
      kind: "plan", title: t("This is my plan. Is it all right?"), reason: notes, steps,
      options: [{ value: "ok", label: t("Go ahead") }, { value: "other", label: t("Another plan") }], input: true,
    });
    const wanted = text.split("\n").map((line) => line.replace(/^\s*(\d+[.)]|[-*])\s+/, "").trim()).filter(Boolean);
    return value === "ok" ? { approved: true, steps: wanted.length ? wanted : steps } : { approved: false, comment: text };
  }

  /** The changes, over the files as the developer has them now (they may have gone on working meanwhile). */
  private async collect(root: string, copy: WorkCopy, base: Omit<AgentResult, "files" | "changes" | "documents" | "report">, tried?: Pick<Work, "check" | "proof" | "review">): Promise<AgentResult> {
    const { changes, documents, skipped } = await copy.changes();
    const files: SourceFile[] = [];
    const wanted: AgentResult["changes"] = [];
    const clashes: string[] = [];
    for (const change of changes) {
      const current = await readProject(vscode.Uri.file(toFull(root, change.path)));
      if (current !== undefined) {
        files.push({ path: change.path, content: current });
      }
      const merged = await mergeWith(current, change);
      wanted.push({ path: change.path, content: merged.content });
      if (merged.clash) {
        clashes.push(change.path);
      }
    }
    const whole = documents.flatMap((document) => {
      const current = readBytes(toFull(root, document.path));
      if (sameBytes(current, document.after)) {
        return []; // the developer already has it
      }
      if (!sameBytes(current, document.before)) {
        clashes.push(document.path);
      }
      return [{ ...document, before: current, action: document.after === undefined ? "delete" as const : current ? "modify" as const : "create" as const }];
    });
    const notes = [base.summary, tried ? checksOf(tried).map((c) => c.text).join(" ") : "", ...notesOf({ clashes, skipped })];
    return {
      ...base, files, changes: wanted, documents: whole, summary: notes.filter(Boolean).join("\n\n"), sound: base.sound && !clashes.length,
      report: tried && reportOf({ ...tried, changes, documents: whole.map((d) => d.path), clashes, skipped }),
    };
  }

  private permissions(autonomy: Autonomy, task: Task): Permissions {
    const allowed = () => this.memory.get<string[]>(ALLOWED_KEY, []);
    return new Permissions(autonomy, async (request, { always, risk }) => {
      const reply = await task.prompt(permissionPrompt(request, always, risk));
      return { answer: reply.value === "once" || reply.value === "always" ? reply.value : "no", comment: reply.text };
    }, { has: (key) => allowed().includes(key), add: (key) => void this.memory.update(ALLOWED_KEY, [...allowed(), key]) });
  }

  /** Reading and searching happen in the copy, with what the agent changed; the commits are those of the project. */
  private toolbox(root: string, copy: WorkCopy): Toolbox {
    const editor = { read: async (relative: string) => copy.read(relative), unsaved: () => [] };
    const box = new Toolbox(copy.folder, editor);
    const project = new Toolbox(root, editor);
    const mine = box.tools.git_changes;
    delete box.tools.git_history;
    if (project.tools.git_history) {
      box.tools.git_history = project.tools.git_history;
      box.tools.git_changes = (args, limit, signal) => (textArg(args, "commit") ? project.tools.git_changes : mine)(args, limit, signal);
    }
    return box;
  }

  private addEditorTools(box: Toolbox, tools: AgentTools, copy: WorkCopy, job: Job): void {
    const { root, permissions: { autonomy }, task } = job;
    const { signal } = task;
    const project = projectTools(root, 60_000, [], () => undefined);
    const asItWas = (name: string): Tool => async (args, limit) => {
      const { text } = await project.run({ id: "", name, arguments: args }, limit - 60, signal);
      return `(In the project as it was before your changes)\n${text}`;
    };
    Object.assign(box.tools, {
      find_definition: asItWas("find_definition"),
      find_references: asItWas("find_references"),
      list_problems: async (args) => problemsIn(copy, textArg(args, "path") ? [await box.resolve(required(args, "path"))] : (await copy.changes()).changes.filter((c) => c.after !== undefined).map((c) => c.path)),
      rename_symbol: (args) => rename(box, tools, copy, args),
      remember: async (args) => {
        const note = required(args, "note");
        await tools.allow({ kind: "note", key: "", title: t("Remember this about the project, in every chat"), detail: note });
        addProjectNote(root, note);
        return "Written down.";
      },
      ask_helpers: (args) => this.helpers(args, job),
    } satisfies Record<string, Tool>);
    if (autonomy === "ask") {
      box.tools.ask_developer = async (args) => {
        const options = (Array.isArray(args.options) ? args.options : []).map(String).filter(Boolean).slice(0, 4);
        const reply = await task.prompt({ kind: "question", title: required(args, "question"), options: options.map((label) => ({ value: label, label })), input: true });
        return `The developer answers: ${reply.text || reply.value || "(nothing)"}`;
      };
    }
  }

  /** Several questions about the code at once, each with its own conversation that only reads. */
  private async helpers(args: Record<string, unknown>, { client, info, root, project, model, did, spent, task: { signal } }: Job): Promise<string> {
    const questions = (Array.isArray(args.questions) ? args.questions : []).map(String).filter((q) => q.trim()).slice(0, MAX_HELPERS);
    if (!questions.length) {
      throw new ToolError('"questions" is missing.');
    }
    const answers: string[] = [];
    let next = 0;
    const helper = async () => {
      for (let i = next++; i < questions.length; i = next++) {
        const tools = projectTools(root, Math.floor((info.tool_chars ?? 60_000) / 2), [], (call) => did(`${t("Helper {0}", i + 1)}: ${describeCall(call)}`));
        try {
          const { reply, tokens } = await askWithTools((use) => client.askStream({ question: questions[i], files: [], activity: "helper", model: model("search"), project, ...use }, () => undefined, signal), tools, signal);
          spent(tokens);
          answers[i] = reply.answer;
        } catch (error) {
          signal.throwIfAborted();
          answers[i] = `Error: ${describe(error)}`;
        }
      }
    };
    await Promise.all(Array.from({ length: HELPERS_AT_ONCE }, helper));
    return questions.map((question, i) => `## ${question}\n\n${answers[i]}`).join("\n\n");
  }

  /** Several parts of the changes at once, each done by a helper in a copy of its own. */
  private async share(tools: AgentTools, box: Toolbox, copy: WorkCopy, args: Record<string, unknown>, job: Job, maxRounds: number, maxTokens: number): Promise<string> {
    const parts = partsOf(args);
    if (tools.planning) {
      throw new ToolError("Not yet: the developer has to approve your plan first.");
    }
    const { client, info, root, project, guide, check, parts: projects, container, environment, permissions, did, spent, used, task: { signal } } = job;
    try {
      return await shareWork(copy, parts, async (part, own) => {
        const mine = this.toolbox(root, own);
        const acting = new AgentTools(own, mine, permissions, { check, ...checksIn(own, projects, settings().agentRelatedTests), changed: false, container, onPlan: () => undefined, onOutput: () => undefined });
        const request = { question: part.task, files: [], guide, project, environment, external: [], activity: "helper", model: job.model(part.simple ? "simple" : "work") };
        try {
          const { text, stopped } = await runAgent({
            send: (use) => client.agentStream({ ...request, ...use }, () => undefined, signal),
            run: (call, limit) => {
              did(`${part.title}: ${describeCall(call)}`);
              return mine.run(call, limit, signal);
            },
            verify: async () => undefined, // the whole is checked, once it is together
            names: HELPER_TOOLS.filter((name) => name in mine.tools), limit: Math.floor((info.tool_chars ?? 60_000) / 2),
            maxRounds, maxTokens, signal, onStep: async () => undefined, onTokens: spent, used,
          });
          return stopped ? `${text}\n(It stopped before finishing: it reached the limit of ${stopped}.)` : text;
        } finally {
          acting.dispose();
        }
      }, signal);
    } finally {
      tools.touched = true;
      box.forget();
    }
  }

  /** The developer's MCP servers that the company allows. One that fails does not stop the task. */
  private async connect(allowed: string[], did: (what: string) => void, signal: AbortSignal): Promise<McpServer[]> {
    const connected = await Promise.all(Object.entries(settings().mcpServers).map(async ([name, server]: [string, McpSettings]) => {
      if (!isAllowed(server, allowed)) {
        did(t("{0} is not used: your company's server does not allow “{1}”", name, describeMcp(server)));
        return undefined;
      }
      try {
        const connection = await McpServer.connect(name, server, signal);
        did(t("Connected to {0} ({1} tools)", name, connection.tools.length));
        return connection;
      } catch (error) {
        did(t("{0} could not be started: {1}", name, describe(error)));
        return undefined;
      }
    }));
    return connected.filter((server) => server !== undefined);
  }
}

/** How to check only what changed in a copy: the projects it belongs to and, if the developer wants, only its tests. */
const checksIn = (copy: WorkCopy, parts: ProjectPart[], related: boolean): Pick<AgentToolsOptions, "checkOf" | "narrow"> => ({
  checkOf: (changed) => joinChecks(partsWith(parts, changed)),
  narrow: !related ? undefined : async (changed) => {
    const all = (await repositoryFiles(copy.folder)).map((f) => f.path);
    let narrowed = false;
    const checks = await Promise.all(partsWith(parts, changed).map(async (part) => {
      const within = (file: string) => path.posix.join(part.folder, file);
      const tests = await relatedTests(filesIn(changed, part), filesIn(all, part), (file) => copy.read(within(file)));
      const command = narrowCheck(part.command, tests, testScript(copy.read(within("package.json"))));
      narrowed ||= command !== undefined;
      return { ...part, command: command ?? part.command };
    }));
    return narrowed ? joinChecks(checks) : undefined;
  },
});

/** The "test" of a package.json. */
function testScript(json: string | undefined): string {
  try {
    return String((JSON.parse(json ?? "{}") as { scripts?: { test?: string } }).scripts?.test ?? "");
  } catch {
    return ""; // it is broken: only the whole check can say so
  }
}

function permissionPrompt(request: PermissionRequest, always: boolean, risk: string | undefined): Prompt {
  const lasting = request.kind === "edit" ? t("Allow all changes in this task") : request.kind === "page" ? t("Always this site, in this project") : t("Always in this project");
  return {
    kind: "permission", title: request.title, reason: request.reason, detail: request.detail, diff: request.kind === "edit",
    warning: request.kind === "external" ? t("This tool belongs to another program: it gets what is shown here, and may act outside this project.") : risk ? riskText(request) : undefined,
    options: [{ value: "once", label: t("Allow") }, ...(always ? [{ value: "always", label: lasting }] : []), { value: "no", label: t("No") }],
    input: true,
  };
}

function riskText({ kind }: PermissionRequest): string {
  return kind === "page"
    ? t("This address is inside your computer or your network, and what it says goes to the model.")
    : t("Look at it twice: it could affect things outside this project.");
}

function environmentText(check: string | undefined, autonomy: Autonomy, inside: string | undefined): string {
  const windows = process.platform === "win32";
  return [
    inside ?? `System: ${windows ? "Windows, commands run in cmd.exe" : `${process.platform}, commands run in /bin/sh`}.`,
    check ? `run_check runs: ${check}` : "No tests or build were found, so there is no run_check: check your work in another way if you can.",
    `${inside ? "" : "Installed dependencies are shared with the project. "}Files that Git ignores are not in the copy.`,
    autonomy === "ask" ? "The developer is asked for permission for each change and command." : "Nobody is watching: decide by yourself, and say in the final answer what you assumed. Risky commands are refused.",
  ].join("\n");
}

/** What the developer should know about the check, whatever the model says. */
function endText({ text, stopped }: Finished): string {
  const why = stopped === "rounds"
    ? t("Stopped: it reached the most steps a task may take (setting devfactory.agentMaxRounds).")
    : stopped ? t("Stopped: it reached the most tokens a task may use (setting devfactory.agentMaxTokens).") : "";
  return [text, why].filter(Boolean).join("\n\n");
}

async function mergeWith(current: string | undefined, { before, after }: WorkChange): Promise<{ content: string | undefined; clash: boolean }> {
  const same = (current === undefined) === (before === undefined) && (current ?? "").replace(/\r\n/g, "\n") === (before ?? "");
  if (same) {
    return { content: after, clash: false };
  }
  const merged = current !== undefined && before !== undefined && after !== undefined ? await mergeChanges(current, before, after) : undefined;
  return merged === undefined ? { content: after, clash: true } : { content: merged, clash: false };
}

/** Opens files of the copy, so the language extensions look at them, and waits until they say something. */
async function problemsIn(copy: WorkCopy, files: string[]): Promise<string> {
  const documents = await Promise.all(files.slice(0, 20).map((file) => openFresh(copy, file)));
  const uris = new Set(documents.map((d) => d.uri.toString()));
  await new Promise<void>((resolve) => {
    let quiet: NodeJS.Timeout | undefined;
    const end = () => {
      clearTimeout(quiet);
      clearTimeout(longest);
      listener.dispose();
      resolve();
    };
    const longest = setTimeout(end, documents.length ? PROBLEMS_MS : 0);
    const listener = vscode.languages.onDidChangeDiagnostics((event) => {
      if (event.uris.some((uri) => uris.has(uri.toString()))) {
        clearTimeout(quiet);
        quiet = setTimeout(end, QUIET_MS);
      }
    });
  });
  const found = documents.flatMap((document, i) => vscode.languages.getDiagnostics(document.uri)
    .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
    .map((d) => `${files[i]}:${d.range.start.line + 1}: ${d.severity === vscode.DiagnosticSeverity.Error ? "error" : "warning"}: ${d.message}`));
  return found.join("\n") || "The IDE shows no problems in those files. Not every language is checked in the copy: run_check is what counts.";
}

/** A file of the copy as it is on the disk, also when VS Code had read it before a change. */
async function openFresh(copy: WorkCopy, relative: string): Promise<vscode.TextDocument> {
  const document = await openDocument(vscode.Uri.file(copy.full(relative)));
  const wanted = (copy.read(relative) ?? "").replace(/^\uFEFF/, "");
  if (document.getText() !== wanted) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), wanted);
    await vscode.workspace.applyEdit(edit);
    await document.save();
  }
  return document;
}

/** Renames with the language extension, in the copy: every file it touches is asked for as a change. */
async function rename(box: Toolbox, tools: AgentTools, copy: WorkCopy, args: Record<string, unknown>): Promise<string> {
  const file = await box.resolve(required(args, "path"));
  const name = required(args, "name");
  const next = required(args, "new_name");
  const document = await openFresh(copy, file);
  const line = (numberArg(args, "line") ?? 1) - 1;
  const near = [0, -1, 1, -2, 2, -3, 3].map((d) => line + d).find((l) => l >= 0 && l < document.lineCount && document.lineAt(l).text.includes(name));
  if (near === undefined) {
    throw new ToolError(`${name} is not in ${file}:${line + 1}.`);
  }
  const position = new vscode.Position(near, document.lineAt(near).text.indexOf(name));
  const ask = async () => {
    const edit = await Promise.resolve(vscode.commands.executeCommand<vscode.WorkspaceEdit>("vscode.executeDocumentRenameProvider", document.uri, position, next)).catch(() => undefined);
    return (edit?.entries() ?? []).filter(([, edits]) => edits.length);
  };
  let touched = await ask();
  // The language extension may still be loading the copy, and know only some files: until it says the same twice.
  for (let tries = 0, before = -1; tries < RENAME_TRIES && touched.length !== before; tries++) {
    before = touched.length;
    await new Promise((resolve) => setTimeout(resolve, RENAME_WAIT_MS));
    touched = await ask();
  }
  if (!touched.length) {
    throw new ToolError(`The IDE cannot rename ${name} in this language: use search_code and edit_file.`);
  }
  const written: string[] = [];
  for (const [uri, edits] of touched) {
    const relative = path.relative(copy.folder, uri.fsPath).split(path.sep).join("/");
    if (relative.startsWith("..") || path.isAbsolute(relative) || relative.split("/").includes("node_modules")) {
      throw new ToolError(`${name} is also used outside the project: it cannot be renamed.`);
    }
    const before = copy.read(relative) ?? "";
    const mark = before.startsWith("\uFEFF") ? "\uFEFF" : "";
    await tools.change(relative, before, mark + applyTextEdits(before.slice(mark.length), edits.map((e) => ({ start: e.range.start, end: e.range.end, text: e.newText }))));
    written.push(`${relative} (${edits.length})`);
  }
  const left = (await git(copy.folder, ["grep", "--untracked", "-lwF", "-e", name]).catch(() => "")).trim(); // it fails if there is none
  return `Renamed in: ${written.join(", ")}.${left ? `\n${name} is still written in these files. See whether they mean the same thing, and change them too if so:\n${left.split("\n").slice(0, 30).join("\n")}` : ""}`;
}

// The agent mode inside VS Code: it gives the model a copy of the project and the tools to work in it, asks the
// developer for permission, and returns what changed. The controller shows it as any other proposal.
import * as vscode from "vscode";
import { permissionPrompt } from "./agent/prompts";
import type { AgentResult } from "./agent/result";
import { AgentRun } from "./agent/run";
import { type Start, startAgain, type Wanted } from "./agent/start";
import type { ReadContext } from "./contextFiles";
import { runAt } from "./core/checkpoints";
import { levelOf } from "./core/effort";
import { addDone, DoneTask, Estimate, estimate } from "./core/estimate";
import type { ServerInfo } from "./core/models";
import { Autonomy, Permissions } from "./core/permissions";
import type { FileStore, SavedRun } from "./core/savedRuns";
import { DevFactoryApi } from "./core/serverClient";
import { Host, settings, Task } from "./host";

const ALLOWED_KEY = "devfactory.agentAllowed";
/** What the tasks done in this project took. */
const DONE_KEY = "devfactory.agentDone";

export class Agent {
  constructor(
    private readonly host: Host,
    private readonly memory: vscode.Memento,
    /** What each run was doing, to go on if it stops. */
    private readonly runs: FileStore<SavedRun>,
    /** Those that finished, to go back to one of their steps. */
    private readonly finished: FileStore<SavedRun>,
  ) {}

  /** The tasks that are being done, by their chat. */
  private readonly working = new Map<string, AgentRun>();

  /** Whether the task of a chat can be told something while it is done. */
  listens(thread: string): boolean {
    return this.working.has(thread);
  }

  /** The developer says something to the agent while it works: it reads it before its next step. */
  tell(thread: string, text: string): void {
    this.working.get(thread)?.tell(text);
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

  /** Goes on with a task that stopped, or from one of its steps if `other` says what to do instead (see startAgain). */
  async resume(client: DevFactoryApi, info: ServerInfo, task: Task, saved: SavedRun, undecided: Wanted[] | undefined, other?: string): Promise<AgentResult> {
    return this.run(client, info, task, await startAgain(saved, undecided, other));
  }

  /** It went on in another message. */
  forget(entryId: string): void {
    this.runs.remove(entryId);
  }

  private async run(client: DevFactoryApi, info: ServerInfo, task: Task, start: Start): Promise<AgentResult> {
    const level = levelOf(settings(), []);
    const run = new AgentRun({
      host: this.host, runs: this.runs, finished: this.finished,
      permissions: (autonomy, of) => this.permissions(autonomy, of),
      copied: () => this.copied(task.thread),
      took: (tokens, seconds) => void this.memory.update(DONE_KEY, addDone(this.done, { level, tokens, seconds })),
    }, client, info, task, start);
    this.working.set(task.thread, run);
    try {
      return await run.run();
    } finally {
      this.working.delete(task.thread);
    }
  }

  private permissions(autonomy: Autonomy, task: Task): Permissions {
    const allowed = () => this.memory.get<string[]>(ALLOWED_KEY, []);
    return new Permissions(autonomy, async (request, { always, risk }) => {
      const reply = await task.prompt(permissionPrompt(request, always, risk));
      return { answer: reply.value === "once" || reply.value === "always" ? reply.value : "no", comment: reply.text };
    }, { has: (key) => allowed().includes(key), add: (key) => void this.memory.update(ALLOWED_KEY, [...allowed(), key]) });
  }
}

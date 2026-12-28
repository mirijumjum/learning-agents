// The tasks for the agent that wait their turn: each one starts when there is room, in the order they were written.
import type { ChatHistory, Thread, WaitingTask } from "./core/history";
import { settings } from "./host";
import type { Tasks } from "./tasks";

export class TaskQueue {
  /** Those of an earlier time (VS Code was closed) wait until the developer starts them. */
  private readonly ready = new Set<string>();

  constructor(
    private readonly history: () => ChatHistory,
    private readonly tasks: Tasks,
    private readonly work: (thread: string, waiting: WaitingTask) => Promise<void>,
  ) {}

  /** In the order they will start. */
  get waiting(): Thread[] {
    return this.history().agentTasks.filter((t) => t.waiting).sort((a, b) => a.waiting!.since - b.waiting!.since);
  }

  isPaused(thread: string): boolean {
    return !this.ready.has(thread);
  }

  /** Leaves a task in the queue. If its turn has come, it resolves when the task ends. */
  add(thread: string, waiting: WaitingTask): Promise<void> {
    this.history().setWaiting(thread, waiting);
    this.ready.add(thread);
    return this.next(thread);
  }

  remove(thread: string): void {
    this.history().setWaiting(thread, undefined);
    this.ready.delete(thread);
  }

  /** Starts those left from an earlier time too. */
  startAll(): Promise<void> {
    this.waiting.forEach((t) => this.ready.add(t.id));
    return this.next();
  }

  private get hasRoom(): boolean {
    const working = this.tasks.busyThreads.filter((id) => this.history().get(id)?.agent).length;
    return this.tasks.hasRoom && working < settings().agentsAtOnce;
  }

  /** Starts the tasks whose turn has come. Resolves when `mine` ends, if it is one of them. */
  async next(mine?: string): Promise<void> {
    let own: Promise<void> | undefined;
    while (this.hasRoom) {
      const thread = this.waiting.find((t) => this.ready.has(t.id) && !this.tasks.isBusy(t.id));
      if (!thread) {
        break;
      }
      const { waiting } = thread;
      this.remove(thread.id);
      const done = this.work(thread.id, waiting!); // it is busy from now on
      if (thread.id === mine) {
        own = done;
      }
    }
    await own;
  }
}

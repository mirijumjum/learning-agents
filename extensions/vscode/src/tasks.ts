// What is running: one task per chat, so the agent can work in one while you ask in another. Each task has its own
// state line, its Cancel button and what it asks the developer.
import * as vscode from "vscode";
import type { ChatHistory, Entry, NewEntry } from "./core/history";
import { t } from "./core/i18n";
import { ApiError, CancelledError } from "./core/serverClient";
import { Prompt, PromptReply, Task, describe } from "./host";

const MAX_AT_ONCE = 4;
/** A task that took this long tells it has finished, if the panel is not on screen. */
const LONG_MS = 15_000;

interface Running {
  label: string;
  abort: AbortController;
  started: number;
  /** How many of its requests wait for their turn in the server. */
  waiting: number;
  asking?: { id: string; prompt: Prompt; resolve: (reply: PromptReply) => void };
}

const labelOf = (task: Running) => (task.waiting > 0 ? t("The server is busy: waiting for your turn…") : task.label);

const askedBy = ({ asking }: Running) => asking && { id: asking.id, ...asking.prompt };

export interface TasksHost {
  history(): ChatHistory;
  notify(): void;
  isPanelVisible(): boolean;
  /** The server no longer knows who this is. */
  signInExpired(message: string): void;
  openThread(id: string): Promise<void>;
  /** Something ended: there is room for another. */
  ended(): void;
  /** Tokens that were used. */
  spent(tokens: number): void;
  /** Tells the developer, outside VS Code, if they are in another window. */
  away(text: string): void;
}

export class Tasks {
  private readonly running = new Map<string, Running>();
  /** The lines under the message box, of each chat. */
  private readonly lines = new Map<string, { status: string; error: string }>();

  constructor(private readonly host: TasksHost) {}

  private get open(): string {
    return this.host.history().current.id;
  }

  private line(thread: string): { status: string; error: string } {
    let line = this.lines.get(thread);
    if (!line) {
      line = { status: "", error: "" };
      this.lines.set(thread, line);
    }
    return line;
  }

  say(status: string, thread = this.open): void {
    this.line(thread).status = status;
  }

  fail(error: string, thread = this.open): void {
    this.line(thread).error = error;
  }

  /** Whether something runs in a chat (the open one by default). */
  isBusy(thread = this.open): boolean {
    return this.running.has(thread);
  }

  get anyBusy(): boolean {
    return this.running.size > 0;
  }

  get busyThreads(): string[] {
    return [...this.running.keys()];
  }

  get hasRoom(): boolean {
    return this.running.size < MAX_AT_ONCE;
  }

  /** What a chat is doing, since when, and what it asks the developer. */
  doing(thread: string): { label: string; started: string; asking: ReturnType<typeof askedBy> } | undefined {
    const task = this.running.get(thread);
    return task && { label: labelOf(task), started: new Date(task.started).toISOString(), asking: askedBy(task) };
  }

  /** A request waits for its turn in the server, or no longer. */
  waiting(signal: AbortSignal, waiting: boolean): void {
    for (const task of this.running.values()) {
      if (task.abort.signal === signal) {
        task.waiting += waiting ? 1 : -1;
        this.host.notify();
      }
    }
  }

  cancel(thread = this.open): void {
    this.running.get(thread)?.abort.abort();
  }

  cancelAll(): void {
    this.running.forEach((task) => task.abort.abort());
  }

  tellBusy(): void {
    void vscode.window.showInformationMessage(t("Patogramer is already working in this chat: wait, press Cancel or open a new one."));
  }

  /** Whether something can start in the open chat; if not, it says why. */
  canStart(thread = this.open): boolean {
    if (this.isBusy(thread)) {
      this.tellBusy();
      return false;
    }
    if (!this.hasRoom) {
      void vscode.window.showInformationMessage(t("Patogramer is already working in {0} chats: wait until one finishes.", MAX_AT_ONCE));
      return false;
    }
    return true;
  }

  /** Runs an action with a "working" state, a Cancel button and its errors in the chat it belongs to. */
  async run(label: string, action: (signal: AbortSignal, task: Task) => Promise<void>, thread = this.open): Promise<void> {
    if (!this.canStart(thread)) {
      return;
    }
    const running: Running = { label, abort: new AbortController(), started: Date.now(), waiting: 0 };
    const { signal } = running.abort;
    this.running.set(thread, running);
    this.lines.delete(thread);
    this.host.notify();
    const task = this.taskFor(thread, running);
    try {
      await action(signal, task);
    } catch (error) {
      task.failed(signal.aborted ? new CancelledError() : error);
    } finally {
      this.running.delete(thread);
      this.host.notify();
      this.announce(thread, running);
      this.host.ended();
    }
  }

  private taskFor(thread: string, running: Running): Task {
    const { signal } = running.abort;
    const history = this.host.history();
    return {
      thread,
      signal,
      reply: (entry: NewEntry): Entry => history.add(entry, new Date(), thread),
      say: (status) => this.say(status, thread),
      working: (label) => {
        running.label = `${label}…`;
        this.host.notify();
      },
      spent: (tokens) => {
        history.spend(thread, tokens);
        this.host.spent(tokens);
      },
      failed: (error) => {
        const cancelled = error instanceof CancelledError;
        history.add({ role: "assistant", kind: cancelled ? "note" : "error", text: describe(error) }, new Date(), thread);
        if (error instanceof ApiError && error.needsSignIn) {
          this.host.signInExpired(describe(error));
        }
      },
      prompt: (prompt) => this.ask(thread, running, prompt),
    };
  }

  /** Asks in the chat; if it is not on screen, a notification says so. */
  private ask(thread: string, running: Running, prompt: Prompt): Promise<PromptReply> {
    const { signal } = running.abort;
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new CancelledError());
        return;
      }
      const end = () => {
        signal.removeEventListener("abort", cancel);
        running.asking = undefined;
        this.host.notify();
      };
      const cancel = () => {
        end();
        reject(new CancelledError());
      };
      signal.addEventListener("abort", cancel, { once: true });
      const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      running.asking = { id, prompt, resolve: (reply) => {
        end();
        resolve(reply);
      } };
      this.host.notify();
      this.host.away(t("Patogramer needs your answer: {0}", prompt.title));
      if (thread !== this.open || !this.host.isPanelVisible()) {
        this.offerToOpen(t("Patogramer needs your answer: {0}", prompt.title), thread);
      }
    });
  }

  answer(id: string, reply: PromptReply): void {
    for (const { asking } of this.running.values()) {
      if (asking?.id === id) {
        asking.resolve(reply);
      }
    }
  }

  /** Something ended in a chat that is not on screen: say so, with a way to go there. */
  private announce(thread: string, { started, abort }: Running): void {
    const chat = this.host.history().list.find((th) => th.id === thread);
    if (!chat || abort.signal.aborted || chat.entries.at(-1)?.role === "user") {
      return; // the last one: a task that was only left in the queue
    }
    if (chat.agent || Date.now() - started > LONG_MS) {
      this.host.away(chat.agent ? t("The agent has finished “{0}”.", chat.title) : t("Patogramer has finished: {0}", chat.title || t("(empty)")));
    }
    if (thread !== this.open) {
      this.offerToOpen(chat.agent ? t("The agent has finished “{0}”.", chat.title) : t("The answer is in the chat “{0}”.", chat.title || t("(empty)")), thread);
    } else if (!this.host.isPanelVisible() && Date.now() - started > LONG_MS) {
      this.offerToOpen(t("Patogramer has finished: {0}", chat.title || t("(empty)")), thread);
    }
  }

  private offerToOpen(message: string, thread: string): void {
    const open = t("Open the chat");
    void vscode.window.showInformationMessage(message, open).then(async (choice) => {
      if (choice === open) {
        await this.host.openThread(thread);
        await vscode.commands.executeCommand("devfactory.openPanel");
      }
    });
  }

  /** The state of the open chat, and what goes on in the others. */
  view() {
    const own = this.running.get(this.open);
    const { status, error } = this.lines.get(this.open) ?? { status: "", error: "" };
    const titles = new Map(this.host.history().chats.map((th) => [th.id, th.title])); // the tasks have their own tab
    return {
      busy: own ? labelOf(own) : "",
      turn: Boolean(own?.waiting),
      status,
      error,
      prompt: own && askedBy(own),
      elsewhere: [...this.running].filter(([thread]) => thread !== this.open && titles.has(thread))
        .map(([id, task]) => ({ id, title: titles.get(id) || t("(empty)"), label: labelOf(task), asking: Boolean(task.asking) })),
    };
  }

  /** For the status bar: what any chat is doing. */
  get label(): string | undefined {
    const all = [...this.running.values()];
    return all.some((task) => task.asking) ? t("It needs your answer") : all[0] && labelOf(all[0]);
  }
}

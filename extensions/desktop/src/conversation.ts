// What the two modes write to, in a window: each thing said is an item of the conversation.
import type { Message, Mode, Question, Ui } from "../../vscode/src/cli/ui";
import { plain } from "../../vscode/src/cli/ui";
import type { PlanStep } from "../../vscode/src/core/agentTools";
import { unifiedDiff } from "../../vscode/src/core/lineDiff";
import type { WorkChange } from "../../vscode/src/core/workCopy";

export type Item =
  | { kind: "user"; mode: Mode; text: string }
  | { kind: "text" | "did" | "note" | "error"; text: string }
  | { kind: "change"; path: string; action: string; diff: string };

/** What is going on now: it is not kept. */
export interface Now {
  working?: string;
  since?: number;
  steps: PlanStep[];
  output: string;
  question?: Question & { id: number };
}

export type Change = { type: "item"; item: Item } | { type: "piece"; text: string } | { type: "now" };

export class Conversation implements Ui {
  onInterrupt: () => void = () => undefined;
  now: Now = { steps: [], output: "" };
  private writing = false;
  private questions = 0;
  private reply: ((key: string | undefined) => void) | undefined;

  constructor(readonly items: Item[], private readonly changed: (change: Change) => void) {}

  welcome(): void {
    // the page does it
  }

  async message(): Promise<Message | undefined> {
    return undefined; // they come from the page when they come
  }

  user(mode: Mode, text: string): void {
    this.add({ kind: "user", mode, text });
  }

  say(text: string): void {
    this.add({ kind: "text", text: plain(text) });
  }

  note(text: string): void {
    this.add({ kind: "note", text: plain(text).trim() });
  }

  error(text: string): void {
    this.add({ kind: "error", text: plain(text) });
  }

  did(text: string): void {
    this.add({ kind: "did", text: plain(text) });
  }

  answer(piece: string): void {
    const text = plain(piece);
    const last = this.items.at(-1);
    if (!this.writing || last?.kind !== "text") {
      this.add({ kind: "text", text });
      this.writing = true;
    } else {
      last.text += text;
      this.changed({ type: "piece", text });
    }
  }

  answered(): void {
    this.writing = false;
  }

  change({ path, action, before, after }: WorkChange): void {
    this.add({ kind: "change", path: plain(path), action, diff: plain(unifiedDiff(path, before, after)) });
  }

  plan(steps: PlanStep[]): void {
    this.set({ steps: steps.map((step) => ({ ...step, text: plain(step.text) })) });
  }

  working(working: string | undefined): void {
    this.answered();
    this.set(working === undefined ? { working, since: undefined, steps: [], output: "" } : { working, since: this.now.since ?? Date.now() });
  }

  output(line: string | undefined): void {
    this.set({ output: plain(line ?? "").slice(0, 300) });
  }

  async choose(question: Question, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    let stop = () => undefined as void;
    try {
      return await new Promise<string | undefined>((resolve, reject) => {
        stop = () => reject(signal!.reason as Error);
        signal?.addEventListener("abort", stop, { once: true });
        this.reply = resolve;
        this.set({ question: { ...question, title: plain(question.title), detail: question.detail && plain(question.detail), id: ++this.questions } });
      });
    } finally {
      signal?.removeEventListener("abort", stop);
      this.reply = undefined;
      this.set({ question: undefined });
    }
  }

  /** The answer to a question: only if it is the one that is asked now. */
  choice(id: number, key: string): void {
    const { question } = this.now;
    if (question?.id === id && question.options.some((option) => option.key === key)) {
      this.reply?.(key);
    }
  }

  clear(): void {
    this.items.length = 0;
  }

  close(): void {
    this.reply?.(undefined);
  }

  private add(item: Item): void {
    this.writing = false;
    this.items.push(item);
    this.changed({ type: "item", item });
  }

  private set(now: Partial<Now>): void {
    this.now = { ...this.now, ...now };
    this.changed({ type: "now" });
  }
}

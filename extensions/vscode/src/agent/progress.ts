// How a task of the agent goes: its message in the chat, what the developer tells it meanwhile, and what is saved to go
// on if it stops.
import { PlanStep } from "../core/agentTools";
import { addPoint } from "../core/checkpoints";
import type { Entry } from "../core/history";
import { t } from "../core/i18n";
import type { FileStore, SavedRun } from "../core/savedRuns";
import { Host, Task } from "../host";
import type { Start } from "./start";

const MAX_ACTIVITY = 200;

type AgentEntry = Extract<Entry, { kind: "agent" }>;

export class Progress {
  /** What is needed to go on with the task. */
  readonly state: SavedRun;
  /** What the model says in this step. */
  text = "";
  tokens = 0;
  private readonly entry: string;
  private readonly activity: string[] = [];
  private readonly said: Array<{ text: string; read: boolean }>;

  constructor(private readonly host: Host, private readonly task: Task, private readonly runs: FileStore<SavedRun>, start: Start) {
    const { root, question, files, selection, guide, active, steps, changes, plan, approved, back, memory, unread } = start;
    this.said = (unread ?? []).map((text) => ({ text, read: false }));
    this.entry = task.reply({ role: "assistant", kind: "agent", text: "", streaming: true, looked: [t("Copying the project…")], plan, said: this.said }).id;
    this.state = {
      root, task: start.task, question, files: files.map((f) => f.path), selection, guide, active, steps, changes, plan, approved,
      back: back ?? { points: [], texts: {} }, memory, unread,
    };
    if (steps.length) {
      this.save(); // it can go on again even if it stops at once
    }
  }

  /** How many things it has done. */
  get count(): number {
    return this.activity.length;
  }

  /** The moments it can go back to. */
  get points(): string[] {
    return this.state.back!.points.map((p) => p.label);
  }

  show(change: Partial<AgentEntry>): void {
    this.host.history.update(this.entry, change as Partial<Entry>, false);
    this.host.notifySoon();
  }

  readonly did = (what: string): void => {
    this.activity.push(what);
    this.show({ looked: this.activity.slice(-MAX_ACTIVITY) });
  };

  readonly spent = (tokens: number): void => {
    this.tokens += tokens;
    this.task.spent(tokens);
    this.show({ tokens: this.tokens });
  };

  write(text: string): void {
    this.text = text;
    this.show({ text });
  }

  setPlan(plan: PlanStep[]): void {
    this.state.plan = plan;
    this.show({ plan });
  }

  /** The developer says something: the agent reads it before its next step. */
  tell(text: string): void {
    this.said.push({ text, read: false });
    this.state.unread = this.unread();
    if (this.runs.has(this.entry)) {
      this.save();
    }
    this.show({ said: this.said });
  }

  /** What the developer has said since the last step, for the model. */
  news(): string | undefined {
    const texts = this.unread();
    if (!texts.length) {
      return undefined;
    }
    this.said.forEach((s) => (s.read = true));
    this.state.unread = [];
    this.show({ said: this.said });
    return `The developer writes to you while you work:\n${texts.join("\n\n")}`;
  }

  private unread(): string[] {
    return this.said.filter((s) => !s.read).map((s) => s.text);
  }

  /** A step ended with these changes: it is a moment to go back to. */
  stepDone(steps: number, planBefore: PlanStep[], changes: SavedRun["changes"]): void {
    const { state } = this;
    if (!state.back!.points.length && changes.length) {
      addPoint(state.back!, t("Before changing anything"), steps - 1, planBefore.length ? planBefore : state.plan, state.changes);
    }
    state.changes = changes;
    addPoint(state.back!, this.activity.at(-1) ?? "", steps, state.plan, changes);
  }

  save(): void {
    this.runs.save(this.entry, this.state);
  }

  /** It finished: there is nothing to go on with, but it can go back to one of its steps. */
  finish(finished: FileStore<SavedRun>): void {
    this.runs.remove(this.entry);
    if (this.points.length) {
      finished.save(this.entry, this.state);
    }
  }

  /** The message stays as it is. */
  end(change: Partial<AgentEntry>): void {
    this.host.history.update(this.entry, { ...change, tokens: this.tokens, points: this.points, streaming: false, live: undefined } as Partial<Entry>);
  }
}

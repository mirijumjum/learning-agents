// What the two modes need from the screen. There are two: the application (app.ts), and plain text for pipes (terminal.ts).
import type { PlanStep } from "../core/agentTools";
import type { WorkChange } from "../core/workCopy";

export type Mode = "chat" | "code";

export interface Message {
  mode: Mode;
  text: string;
}

export interface Option {
  /** The letter that chooses it. */
  key: string;
  label: string;
}

export interface Question {
  title: string;
  /** Exactly what would be done. */
  detail?: string;
  warning?: string;
  options: Option[];
}

/** What is said when it starts. */
export interface Welcome {
  root: string;
  model: string;
}

export interface Ui {
  /** What Ctrl+C does while something runs. */
  onInterrupt: () => void;
  welcome(about: Welcome): void;
  /** The next message, or undefined to leave. */
  message(mode: Mode): Promise<Message | undefined>;
  /** The letter of an option. Undefined: there is nobody to answer. */
  choose(question: Question, signal?: AbortSignal): Promise<string | undefined>;
  say(text: string): void;
  /** Something less important than the answer. */
  note(text: string): void;
  error(text: string): void;
  /** What the model is saying, as it arrives, and its end. */
  answer(piece: string): void;
  answered(): void;
  /** What the model looked at or did. */
  did(text: string): void;
  plan(steps: PlanStep[]): void;
  change(change: WorkChange): void;
  /** What is running now; undefined when it ends. */
  working(what: string | undefined): void;
  /** The last line of a command that is running. */
  output(line: string | undefined): void;
  /** Another conversation begins. */
  clear(): void;
  close(): void;
}

/** What a model, a file or a command says cannot move the cursor nor hide what the developer is asked about. */
// eslint-disable-next-line no-control-regex
export const plain = (text: string) => text.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");

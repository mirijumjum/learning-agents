// Plain text, one line after another: for when what is written goes to a file or to another program.
import * as readline from "node:readline";
import type { PlanStep } from "../core/agentTools";
import { t } from "../core/i18n";
import { unifiedDiff } from "../core/lineDiff";
import type { WorkChange } from "../core/workCopy";
import { Message, Mode, Question, Ui, Welcome, plain } from "./ui";

const MARKS: Record<PlanStep["status"], string> = { done: "x", doing: ">", pending: " " };

export class PlainText implements Ui {
  onInterrupt: () => void = () => this.close();
  private readonly reader = readline.createInterface({ input: process.stdin, terminal: false });
  private readonly lines: string[] = [];
  private closed = false;
  private arrived: () => void = () => undefined;
  private midLine = false;

  constructor() {
    this.reader.on("line", (line) => {
      this.lines.push(line);
      this.arrived();
    });
    this.reader.on("close", () => {
      this.closed = true;
      this.arrived();
    });
  }

  close(): void {
    this.reader.close();
    process.stdin.destroy(); // or the program would wait for whoever is still writing to it
  }

  welcome({ root, model }: Welcome): void {
    this.say(`Patogramer · ${model} · ${root}`);
  }

  async message(mode: Mode): Promise<Message | undefined> {
    const text = await this.line(`\n${mode}>`);
    return text === undefined ? undefined : { mode, text };
  }

  async choose({ title, detail, warning, options }: Question, signal?: AbortSignal): Promise<string | undefined> {
    this.say(`\n${title}${detail ? `\n  ${detail}` : ""}`);
    if (warning) {
      this.error(warning);
    }
    for (;;) {
      const answer = (await this.line(`(${options.map((o) => `${o.key}: ${o.label}`).join(", ")})`, signal))?.trim().toLowerCase();
      if (answer === undefined || options.some((o) => o.key === answer)) {
        return answer;
      }
    }
  }

  say(text: string): void {
    this.answered();
    process.stdout.write(`${plain(text)}\n`);
  }

  note(text: string): void {
    this.say(text);
  }

  error(text: string): void {
    this.say(text);
  }

  answer(piece: string): void {
    this.midLine = true;
    process.stdout.write(plain(piece));
  }

  answered(): void {
    if (this.midLine) {
      this.midLine = false;
      process.stdout.write("\n");
    }
  }

  did(text: string): void {
    this.say(`  - ${text}`);
  }

  plan(steps: PlanStep[]): void {
    this.say(steps.map((step) => `  [${MARKS[step.status]}] ${step.text}`).join("\n"));
  }

  change({ path, before, after }: WorkChange): void {
    this.say((unifiedDiff(path, before, after) || path).trimEnd());
  }

  working(what: string | undefined): void {
    if (what === undefined) {
      this.answered();
    }
  }

  output(): void {
    // only the application shows it
  }

  clear(): void {
    this.say(t("New conversation"));
  }

  private async line(prompt: string, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    this.say(prompt);
    while (!this.lines.length && !this.closed) {
      await new Promise<void>((resolve) => {
        this.arrived = resolve;
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      signal?.throwIfAborted();
    }
    return this.lines.shift();
  }
}

// What is read from the terminal and written to it.
import * as readline from "node:readline";

/** The lines of a pasted text arrive one after another: they are one message. */
const PASTE_MS = 40;

/** What a model, a file or a command says cannot move the cursor nor hide what the developer is asked about. */
// eslint-disable-next-line no-control-regex
export const plain = (text: string) => text.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");

export class Terminal {
  /** What Ctrl+C does. */
  onInterrupt: () => void = () => this.close();
  private readonly reader = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
  private readonly interactive = Boolean(process.stdin.isTTY);
  private readonly colors = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  private readonly lines: string[] = [];
  private closed = false;
  private arrived: () => void = () => undefined;

  constructor() {
    this.reader.on("line", (line) => {
      this.lines.push(line);
      this.arrived();
    });
    this.reader.on("close", () => {
      this.closed = true;
      this.arrived();
    });
    this.reader.on("SIGINT", () => this.onInterrupt());
  }

  close(): void {
    this.reader.close();
    process.stdin.destroy(); // or the program would wait for whoever is still writing to it
  }

  write(text: string): void {
    process.stdout.write(plain(text));
  }

  say(text = ""): void {
    this.write(`${text}\n`);
  }

  /** Something less important than the answer. */
  note(text: string): void {
    this.painted(text, 90);
  }

  error(text: string): void {
    this.painted(text, 31);
  }

  diff(text: string): void {
    for (const line of text.trimEnd().split("\n")) {
      this.painted(line, line.startsWith("+") ? 32 : line.startsWith("-") ? 31 : line.startsWith("@@") ? 36 : 0);
    }
  }

  private painted(text: string, color: number): void {
    process.stdout.write(this.colors && color ? `\u001b[${color}m${plain(text)}\u001b[0m\n` : `${plain(text)}\n`);
  }

  /** The next message, or undefined when there are no more. */
  async message(prompt: string): Promise<string | undefined> {
    const first = await this.line(prompt);
    if (first === undefined || !this.interactive) {
      return first;
    }
    await new Promise((resolve) => setTimeout(resolve, PASTE_MS));
    return [first, ...this.lines.splice(0)].join("\n");
  }

  /** One of some letters. Undefined: there is nobody to answer. */
  async choose(prompt: string, letters: string[], signal?: AbortSignal): Promise<string | undefined> {
    if (this.interactive) {
      this.lines.length = 0; // it was written before seeing the question
    }
    for (;;) {
      const answer = (await this.line(prompt, signal))?.trim().toLowerCase();
      if (answer === undefined || letters.includes(answer)) {
        return answer;
      }
    }
  }

  private async line(prompt: string, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    if (this.closed) { // what was piped in may still have answers
      this.say(prompt);
    } else {
      this.reader.setPrompt(plain(prompt));
      this.reader.prompt();
    }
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

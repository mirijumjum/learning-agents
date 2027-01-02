// The application: what was said stays above, as in any terminal, and below there is a part that is drawn again and again,
// with what is being done, the text box and the menus.
import * as readline from "node:readline";
import type { PlanStep } from "../core/agentTools";
import { t } from "../core/i18n";
import type { WorkChange } from "../core/workCopy";
import { Editor } from "./editor";
import { Markdown, bold, clip, cyan, diffLines, dim, green, grey, red, widthOf, wrap, yellow } from "./paint";
import { Message, Mode, Question, Ui, Welcome, plain } from "./ui";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_MS = 100;
/** Text is easier to read in short lines. */
const MAX_WIDTH = 110;
const MAX_MENU = 8;
const MAX_BOX = 10;
/** What was being typed when a question appears does not answer it. */
const DEAF_MS = 400;
const DUCK = ["   __    ", " <(o )___", "  ( ._> /", "   `---' "];
const MARKS: Record<PlanStep["status"], string> = { done: green("✔"), doing: yellow("▸"), pending: grey("○") };

interface Key {
  name?: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
}

interface Item {
  value: string;
  about: string;
}

interface Asking {
  question: Question;
  chosen: number;
  since: number;
  /** Something is running, so Esc stops it. */
  running: boolean;
  answer(key: string | undefined): void;
}

interface Row {
  text: string;
  cursor?: number;
}

export class App implements Ui {
  onInterrupt: () => void = () => undefined;
  private readonly editor = new Editor();
  private mode: Mode = "chat";
  /** That of the last message: the developer may have changed it since. */
  private sentMode: Mode | undefined;
  /** Enter was pressed while something was running. */
  private queued = false;
  private model = "";
  private markdown = new Markdown();
  /** The line of the answer that is not complete yet. */
  private partial = "";
  private answering = false;
  private steps: PlanStep[] = [];
  private busy: { what: string; since: number } | undefined;
  private lastOutput = "";
  private waiting: ((message: Message | undefined) => void) | undefined;
  private asking: Asking | undefined;
  private files: string[] = [];
  private menuAt = 0;
  /** The text whose menu was closed with Esc. */
  private menuClosed: string | undefined;
  private hint = "";
  private pasted: string | undefined;
  /** Enter was pressed: it sends, unless more text comes right after it (a terminal that does not tell what is pasted). */
  private entering = false;
  private closed = false;
  private drawn = { above: 0, lines: [] as string[] };
  private frame: NodeJS.Timeout | undefined;
  private readonly clock: NodeJS.Timeout;
  private readonly restore = () => this.close();

  /** `listFiles`: those that can be named with "@". */
  constructor(private readonly listFiles: () => Promise<string[]>) {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.on("keypress", this.onKey);
    process.stdin.resume();
    process.stdout.on("resize", this.onResize);
    process.on("exit", this.restore);
    process.stdout.write("\u001b[?2004h"); // it tells what is pasted
    this.clock = setInterval(() => this.busy && !this.asking && this.draw(), FRAME_MS);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.flush();
    process.stdout.write(`${this.erased()}\u001b[?2004l\u001b[?25h`);
    this.closed = true;
    clearInterval(this.clock);
    clearTimeout(this.frame);
    process.off("exit", this.restore);
    process.stdout.off("resize", this.onResize);
    process.stdin.off("keypress", this.onKey);
    process.stdin.setRawMode(false);
    process.stdin.destroy();
    this.asking?.answer(undefined);
    this.waiting?.(undefined);
  }

  // --- What stays above ---------------------------------------------------------------
  welcome({ root, model }: Welcome): void {
    this.model = model;
    const about = [bold("Patogramer"), grey(model), grey(clip(plain(root), this.width - 18)), ""];
    const inside = DUCK.map((line, i) => `${yellow(line)}   ${about[i]}`);
    const size = Math.max(...inside.map(widthOf)) + 2;
    this.print([
      yellow(`╭${"─".repeat(size)}╮`),
      ...inside.map((line) => `${yellow("│")} ${line}${" ".repeat(size - 1 - widthOf(line))}${yellow("│")}`),
      yellow(`╰${"─".repeat(size)}╯`), "",
      ...wrap(t("Ask about your code, or press Shift+Tab to program. Write / for the commands and @ to name a file."), this.width).map(grey),
    ]);
  }

  say(text: string): void {
    this.flush();
    const markdown = new Markdown();
    this.print(["", ...plain(text).split("\n").flatMap((line) => markdown.line(line, this.width))]);
  }

  note(text: string): void {
    this.flush();
    this.print(wrap(plain(text), this.width - 2).map((line) => `  ${grey(line)}`));
  }

  error(text: string): void {
    this.flush();
    this.print(["", ...plain(text).split("\n").flatMap((line) => wrap(line, this.width - 2)).map((line, i) => red(`${i ? " " : "✖"} ${line}`))]);
  }

  answer(piece: string): void {
    const lines = (this.partial + plain(piece)).split("\n");
    this.partial = lines.pop()!;
    if (!this.answering) {
      this.answering = true;
      this.print([""]);
    }
    if (lines.length) {
      this.print(lines.flatMap((line) => this.markdown.line(line, this.width)));
    } else {
      this.soon();
    }
  }

  answered(): void {
    this.flush();
  }

  did(text: string): void {
    this.flush();
    this.print([`${green("●")} ${clip(plain(text).replace(/\s+/g, " "), this.width - 2)}`]);
  }

  plan(steps: PlanStep[]): void {
    this.steps = steps;
    this.soon();
  }

  change({ path, before, after }: WorkChange): void {
    this.flush();
    const { lines, added, removed } = diffLines(plain(path), before && plain(before), after && plain(after), this.width);
    const what = before === undefined ? t("New") : after === undefined ? t("Deleted") : t("Changed");
    this.print(["", `${yellow("●")} ${bold(plain(path))} ${grey(what)} ${green(`+${added}`)} ${red(`-${removed}`)}`, ...lines]);
  }

  clear(): void {
    this.print(["", grey(`── ${t("New conversation")} ${"─".repeat(20)}`)]);
  }

  // --- What is asked ------------------------------------------------------------------
  async message(mode: Mode): Promise<Message | undefined> {
    if (mode !== this.sentMode) { // the first time, or a command changed it
      this.mode = mode;
    }
    void this.listFiles().then((files) => (this.files = files), () => undefined);
    if (this.closed) {
      return undefined;
    }
    const message = await new Promise<Message | undefined>((resolve) => {
      this.waiting = resolve;
      if (this.queued) {
        this.send();
      }
      this.draw();
    });
    this.waiting = undefined;
    return message;
  }

  async choose(question: Question, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    if (this.closed) {
      return undefined;
    }
    this.flush();
    const { title, detail, warning } = question;
    this.print(["", bold(plain(title)), ...(detail ? plain(detail).split("\n").flatMap((l) => wrap(l, this.width - 4)).map((l) => `  ${cyan(l)}`) : []), ...(warning ? wrap(warning, this.width).map(red) : [])]);
    let stop = () => undefined as void;
    try {
      return await new Promise<string | undefined>((resolve, reject) => {
        stop = () => reject(signal!.reason as Error);
        signal?.addEventListener("abort", stop, { once: true });
        this.asking = { question, chosen: 0, since: Date.now(), running: signal !== undefined, answer: resolve };
        process.stdout.write("\u0007"); // it may be a while since anybody looked
        this.draw();
      });
    } finally {
      signal?.removeEventListener("abort", stop);
      this.asking = undefined;
      this.draw();
    }
  }

  working(what: string | undefined): void {
    this.flush();
    this.busy = what === undefined ? undefined : { what, since: this.busy?.since ?? Date.now() };
    if (!this.busy) {
      this.steps = [];
      this.lastOutput = "";
    }
    this.draw();
  }

  output(line: string | undefined): void {
    this.lastOutput = plain(line ?? "");
    this.soon();
  }

  // --- The keys -----------------------------------------------------------------------
  private readonly onKey = (text: string | undefined, key: Key) => {
    if (key.name === "paste-start") {
      this.pasted = "";
    } else if (key.name === "paste-end") {
      const pasted = this.pasted ?? "";
      this.pasted = undefined;
      if (!this.asking) {
        this.editor.insert(plain(pasted.replace(/\r\n?/g, "\n")));
      }
    } else if (this.pasted !== undefined) {
      this.pasted += text ?? "";
      return;
    } else if (this.asking) {
      this.answerKey(this.asking, text, key);
    } else {
      this.writeKey(text, key);
    }
    this.soon();
  };

  private answerKey(asking: Asking, text: string | undefined, { name, ctrl }: Key): void {
    const { question: { options }, running } = asking;
    if (ctrl && name === "c") {
      return running ? this.onInterrupt() : asking.answer(undefined);
    }
    if (Date.now() - asking.since < DEAF_MS) {
      return;
    }
    if (name === "escape" && running) {
      this.onInterrupt();
    } else if (name === "up" || name === "down") {
      asking.chosen = (asking.chosen + (name === "up" ? options.length - 1 : 1)) % options.length;
    } else if (name === "return") {
      asking.answer(options[asking.chosen].key);
    } else if (options.some((o) => o.key === text?.toLowerCase())) {
      asking.answer(text!.toLowerCase());
    }
  }

  private writeKey(text: string | undefined, key: Key): void {
    const { name = "", ctrl, meta, shift } = key;
    const { editor } = this;
    const menu = this.menu();
    if (this.entering) { // more text in the same breath: it was pasted
      this.entering = false;
      editor.insert("\n");
    }
    const hint = this.hint;
    this.hint = "";
    this.queued = false;
    if (ctrl && name === "c") {
      return this.interrupt(hint);
    }
    if (name === "escape") {
      if (menu.length) {
        this.menuClosed = editor.text;
      } else if (this.busy) {
        this.onInterrupt();
      }
    } else if (ctrl && name === "d" && !editor.text && this.waiting) {
      this.waiting(undefined);
    } else if (name === "tab" && shift) {
      this.mode = this.mode === "chat" ? "code" : "chat";
    } else if (menu.length && (name === "up" || name === "down")) {
      this.menuAt = (Math.min(this.menuAt, menu.length - 1) + (name === "up" ? menu.length - 1 : 1)) % menu.length;
    } else if (menu.length && (name === "tab" || (name === "return" && !meta && !this.isWhole(menu)))) {
      this.complete(menu[Math.min(this.menuAt, menu.length - 1)]);
    } else if (name === "enter" || (name === "return" && (meta || shift))) {
      editor.insert("\n");
    } else if (name === "return") {
      if (!this.waiting) {
        this.queued = Boolean(editor.text.trim());
        this.hint = this.queued ? t("It is sent when this ends") : "";
        return;
      }
      this.entering = true;
      setImmediate(() => this.entering && this.send());
    } else if (!editor.key(name, { ctrl, meta }) && text && !ctrl && !meta && name !== "tab" && plain(text)) {
      editor.insert(plain(text));
      this.menuAt = 0;
    }
  }

  private interrupt(hint: string): void {
    if (this.busy) {
      this.onInterrupt();
    } else if (this.editor.text) {
      this.editor.set("");
    } else if (hint) {
      this.waiting?.(undefined);
    } else {
      this.hint = t("Ctrl+C again to leave");
    }
  }

  private send(): void {
    this.entering = false;
    this.queued = false;
    this.hint = "";
    if (!this.editor.text.trim()) {
      return;
    }
    const text = this.editor.take();
    this.print(["", ...text.split("\n").flatMap((line, i) => wrap(line, this.width - 2).map((part, j) => `${i || j ? "  " : `${this.paint("❯")} `}${bold(part)}`))]);
    this.sentMode = this.mode;
    this.waiting?.({ mode: this.mode, text });
  }

  // --- The menus of "/" and "@" -------------------------------------------------------
  private word(): string {
    return /(?:^|\s)(@\S*)$/.exec(this.editor.text.slice(0, this.editor.at))?.[1] ?? "";
  }

  private menu(): Item[] {
    const { text } = this.editor;
    if (this.menuClosed === text) {
      return [];
    }
    if (/^\/\w*$/.test(text)) {
      return commands().filter((c) => c.value.startsWith(text));
    }
    const word = this.word().slice(1).toLowerCase();
    if (!this.word()) {
      return [];
    }
    const name = (file: string) => file.toLowerCase().split("/").pop()!;
    const found = this.files.filter((file) => file.toLowerCase().includes(word));
    return [...found.filter((f) => name(f).startsWith(word)), ...found.filter((f) => !name(f).startsWith(word))].slice(0, MAX_MENU).map((value) => ({ value, about: "" }));
  }

  /** The command is already written whole: Enter sends it. */
  private isWhole(menu: Item[]): boolean {
    const word = this.word();
    return word ? menu.some((item) => `@${item.value}` === word) : menu[Math.min(this.menuAt, menu.length - 1)].value === this.editor.text;
  }

  private complete({ value }: Item): void {
    const { editor } = this;
    const word = this.word();
    if (word) {
      editor.replace(editor.at - word.length, editor.at, `@${value} `);
    } else {
      editor.set(value);
    }
    this.menuAt = 0;
  }

  // --- The drawing --------------------------------------------------------------------
  /** The last column stays free: some terminals jump to the next line when it is written. */
  private get columns(): number {
    return Math.max(30, (process.stdout.columns || 80) - 1);
  }

  private get width(): number {
    return Math.min(this.columns, MAX_WIDTH);
  }

  private paint(text: string): string {
    return this.mode === "chat" ? cyan(text) : yellow(text);
  }

  private below(): Row[] {
    const rows: Row[] = [];
    const add = (...lines: string[]) => lines.forEach((text) => rows.push({ text }));
    if (this.partial) {
      add(...this.markdown.line(this.partial, this.width, true));
    }
    if (this.asking) {
      const { question: { options }, chosen } = this.asking;
      options.forEach((o, i) => add(`${i === chosen ? yellow("❯") : " "} ${i === chosen ? bold(o.label) : o.label} ${grey(`(${o.key})`)}`));
      return rows;
    }
    if (this.busy) {
      add("", ...this.steps.map((step) => `  ${MARKS[step.status]} ${clip(plain(step.text), this.width - 4)}`));
      const seconds = Math.floor((Date.now() - this.busy.since) / 1000);
      add(`${yellow(SPINNER[Math.floor(Date.now() / FRAME_MS) % SPINNER.length])} ${clip(this.busy.what, this.width - 30)} ${grey(`${seconds} s · ${t("Esc to stop")}`)}`);
      if (this.lastOutput) {
        add(`  ${dim(clip(this.lastOutput, this.width - 2))}`);
      }
    }
    return [...rows, { text: "" }, ...this.box()];
  }

  private box(): Row[] {
    const inner = this.width - 4;
    const { lines, row, column } = this.editor.layout(inner - 2);
    const first = Math.max(0, Math.min(row - MAX_BOX + 1, lines.length - MAX_BOX));
    const placeholder = this.mode === "chat" ? t("Ask something about the project…") : t("Describe a task…");
    const rows: Row[] = [{ text: this.paint(`╭${"─".repeat(inner + 2)}╮`) }];
    lines.slice(first, first + MAX_BOX).forEach((line, i) => {
      const shown = this.editor.text ? line : grey(clip(placeholder, inner - 2));
      const mark = first + i === 0 ? this.paint("❯") : " ";
      rows.push({
        text: `${this.paint("│")} ${mark} ${shown}${" ".repeat(Math.max(0, inner - 2 - widthOf(shown)))} ${this.paint("│")}`,
        cursor: first + i === row ? 4 + column : undefined,
      });
    });
    rows.push({ text: this.paint(`╰${"─".repeat(inner + 2)}╯`) });
    const menu = this.menu();
    const at = Math.min(this.menuAt, menu.length - 1);
    menu.forEach((item, i) => rows.push({ text: `  ${i === at ? this.paint(bold(clip(item.value, inner))) : clip(item.value, inner)}${item.about ? grey(`  ${clip(item.about, inner - 10)}`) : ""}` }));
    if (!menu.length) {
      const name = this.mode === "chat" ? t("chat: changes nothing") : t("program: works in a copy and asks");
      rows.push({ text: `  ${this.hint ? yellow(this.hint) : `${this.paint(name)} ${grey(`· ${t("Shift+Tab changes")} · ${clip(this.model, 30)}`)}`}` });
    }
    return rows;
  }

  /** Goes back over what was drawn below, and erases it. */
  private erased(): string {
    return `${this.drawn.above ? `\u001b[${this.drawn.above}A` : ""}\r\u001b[J`;
  }

  /** Writes lines that stay, above what is drawn below. */
  private print(lines: string[]): void {
    this.draw(lines.map((line) => `${line}\n`).join(""));
  }

  private draw(above = ""): void {
    if (this.closed) {
      if (above) {
        process.stdout.write(above);
      }
      return;
    }
    clearTimeout(this.frame);
    this.frame = undefined;
    const rows = this.waiting || this.busy || this.asking || this.partial ? this.below().slice(1 - (process.stdout.rows || 24)) : [];
    const lines = rows.map((row) => row.text);
    let end = "\u001b[?25l";
    const at = rows.findIndex((row) => row.cursor !== undefined);
    if (at >= 0) {
      const up = rows.length - 1 - at;
      end = `${up ? `\u001b[${up}A` : ""}\r\u001b[${rows[at].cursor}C\u001b[?25h`;
    }
    const erased = this.erased();
    this.drawn = { above: at >= 0 ? at : Math.max(0, rows.length - 1), lines };
    process.stdout.write(`\u001b[?25l${erased}${above}${lines.join("\n")}${end}`);
  }

  /** Several changes at once are drawn once. */
  private soon(): void {
    this.frame ??= setTimeout(() => this.draw(), 15);
  }

  /** Narrower, the terminal splits the lines that no longer fit: there is more to go back over. */
  private readonly onResize = () => {
    const columns = process.stdout.columns || 80;
    const { above, lines } = this.drawn;
    this.drawn.above = lines.slice(0, above).reduce((sum, line) => sum + Math.max(1, Math.ceil(widthOf(line) / columns)), 0);
    this.draw();
  };

  /** The answer ends here, or something else has to be written after it. */
  private flush(): void {
    const { partial } = this;
    if (partial) {
      this.partial = "";
      this.print(this.markdown.line(partial, this.width));
    }
    if (this.answering) {
      this.answering = false;
      this.markdown = new Markdown();
    }
  }
}

export const commands = (): Item[] => [
  { value: "/chat", about: t("ask about the project, without changing it") },
  { value: "/code", about: t("do a task in a copy, and decide then whether to keep it") },
  { value: "/new", about: t("another conversation") },
  { value: "/help", about: t("the commands and the keys") },
  { value: "/exit", about: t("leave") },
];

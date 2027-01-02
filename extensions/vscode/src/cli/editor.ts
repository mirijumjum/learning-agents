// The text box: what is written, where the cursor is, and what was written before.
import { characters, widthOf } from "./paint";

export class Editor {
  text = "";
  /** Where the cursor is, in the text. */
  at = 0;
  private readonly sent: string[] = [];
  private place = 0;
  private draft = "";

  set(text: string): void {
    this.text = text;
    this.at = text.length;
  }

  insert(text: string): void {
    this.replace(this.at, this.at, text);
  }

  replace(from: number, to: number, text: string): void {
    this.text = this.text.slice(0, from) + text + this.text.slice(to);
    this.at = from + text.length;
  }

  /** Takes the message out of the box, and remembers it. */
  take(): string {
    const text = this.text;
    if (text.trim() && this.sent.at(-1) !== text) {
      this.sent.push(text);
    }
    this.place = this.sent.length;
    this.set("");
    return text;
  }

  /** Whether the key was for the box. */
  key(name: string, { ctrl, meta }: { ctrl: boolean; meta: boolean }): boolean {
    const byWord = ctrl || meta;
    switch (ctrl && name.length === 1 ? `ctrl+${name}` : name) {
      case "left":
        this.at = this.left(byWord);
        return true;
      case "right":
        this.at = this.right(byWord);
        return true;
      case "home":
      case "ctrl+a":
        this.at = this.lineStart();
        return true;
      case "end":
      case "ctrl+e":
        this.at = this.lineEnd();
        return true;
      case "backspace":
        this.replace(this.left(byWord), this.at, "");
        return true;
      case "ctrl+w":
        this.replace(this.left(true), this.at, "");
        return true;
      case "ctrl+u":
        this.replace(this.lineStart(), this.at, "");
        return true;
      case "delete": {
        const from = this.at;
        this.replace(from, this.right(byWord), "");
        return true;
      }
      case "up":
      case "down":
        this.vertical(name === "up" ? -1 : 1);
        return true;
      default:
        return false;
    }
  }

  /** The lines as they fit in the box, and the cursor in them. */
  layout(width: number): { lines: string[]; row: number; column: number } {
    const lines = [""];
    let [used, row, column, offset] = [0, 0, 0, 0];
    const mark = () => {
      if (offset === this.at) {
        [row, column] = [lines.length - 1, used];
      }
    };
    for (const c of characters(this.text)) {
      const size = widthOf(c);
      if (c !== "\n" && used + size > width) {
        lines.push("");
        used = 0;
      }
      mark();
      if (c === "\n") {
        lines.push("");
        used = 0;
      } else {
        lines[lines.length - 1] += c;
        used += size;
      }
      offset += c.length;
    }
    if (used >= width) { // the cursor needs a place
      lines.push("");
      used = 0;
    }
    mark();
    return { lines, row, column };
  }

  private left(word: boolean): number {
    const before = this.text.slice(0, this.at);
    return word ? before.replace(/\S+\s*$|\s+$/, "").length : before.length - (characters(before).at(-1)?.length ?? 0);
  }

  private right(word: boolean): number {
    const after = this.text.slice(this.at);
    return this.at + (word ? (/^\s*\S*/.exec(after)?.[0].length ?? 0) : (characters(after)[0]?.length ?? 0));
  }

  private lineStart(): number {
    return this.text.lastIndexOf("\n", this.at - 1) + 1;
  }

  private lineEnd(): number {
    const end = this.text.indexOf("\n", this.at);
    return end < 0 ? this.text.length : end;
  }

  /** To the line above or below; from the first and the last one, to the other messages. */
  private vertical(step: 1 | -1): void {
    const column = this.at - this.lineStart();
    if (step < 0 && this.lineStart() > 0) {
      this.at = this.lineStart() - 1;
      this.at = Math.min(this.lineStart() + column, this.at);
    } else if (step > 0 && this.lineEnd() < this.text.length) {
      this.at = this.lineEnd() + 1;
      this.at = Math.min(this.at + column, this.lineEnd());
    } else if (this.sent[this.place + step] !== undefined || (step > 0 && this.place === this.sent.length - 1)) {
      if (this.place === this.sent.length) {
        this.draft = this.text;
      }
      this.place += step;
      this.set(this.sent[this.place] ?? this.draft);
    }
  }
}

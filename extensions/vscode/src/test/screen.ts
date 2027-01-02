// A terminal that is not there: it understands what the application writes (see cli/app.ts), and says what would be seen.
import { characters, widthOf } from "../cli/paint";

export class Screen {
  private readonly lines: string[][] = [[]];
  private row = 0;
  private column = 0;
  private rest = "";

  constructor(private readonly columns: number, private readonly rows: number) {}

  /** All that was written, also what no longer fits above. */
  get text(): string {
    return this.lines.map((line) => Array.from(line, (c) => c ?? " ").join("").trimEnd()).join("\n");
  }

  write(data: string): void {
    let text = this.rest + data;
    this.rest = /\u001b(\[[0-9;?]*)?$/.exec(text)?.[0] ?? "";
    text = text.slice(0, text.length - this.rest.length);
    for (const [part, code, number, letter] of text.matchAll(/\u001b\[(([0-9;?]*)([A-Za-z]))|[^\u001b]+/g)) {
      if (code === undefined) {
        this.put(part);
      } else if (letter === "A") { // not above what is seen
        this.row = Math.max(0, this.lines.length - this.rows, this.row - Number(number || 1));
      } else if (letter === "C") {
        this.column = Math.min(this.columns - 1, this.column + Number(number || 1));
      } else if (letter === "J") {
        this.lines.length = this.row + 1;
        this.lines[this.row].length = Math.min(this.lines[this.row].length, this.column);
      } else if (!"mhl".includes(letter)) {
        throw new Error(`The screen does not know ${JSON.stringify(part)}`);
      }
    }
  }

  private put(text: string): void {
    for (const c of characters(text)) {
      if (c === "\r" || c === "\n" || c === "\r\n") {
        this.column = 0;
        this.row += c === "\r" ? 0 : 1;
      } else if (c !== "\u0007") {
        const size = widthOf(c);
        if (this.column + size > this.columns) {
          this.column = 0;
          this.row++;
        }
        this.line()[this.column] = c;
        if (size === 2) {
          this.line()[this.column + 1] = "";
        }
        this.column += size;
      }
      this.line();
    }
  }

  private line(): string[] {
    while (this.lines.length <= this.row) {
      this.lines.push([]);
    }
    return this.lines[this.row];
  }
}

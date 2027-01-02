// Colors, widths and wrapping: how a text looks in a terminal.
import { stripVTControlCharacters } from "node:util";
import { unifiedDiff } from "../core/lineDiff";

const colors = !process.env.NO_COLOR;
const style = (open: string, close: number) => (text: string) => (colors && text ? `\u001b[${open}m${text}\u001b[${close}m` : text);

export const bold = style("1", 22);
export const dim = style("2", 22);
export const red = style("31", 39);
export const green = style("32", 39);
export const yellow = style("33", 39);
export const cyan = style("36", 39);
export const grey = style("90", 39);

const segments = new Intl.Segmenter();
/** What the eye sees as one character: an emoji or a letter with its accent may be several. */
export const characters = (text: string): string[] => [...segments.segment(text)].map((s) => s.segment);

/** Those that take two columns: emoji, and the writing of China, Japan and Korea. */
const WIDE = /^(?:\p{Emoji_Presentation}|.\ufe0f|[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}])/u;

export const widthOf = (text: string): number => characters(stripVTControlCharacters(text)).reduce((sum, c) => sum + (WIDE.test(c) ? 2 : 1), 0);

/** Cuts a text without colors to what fits. */
export function clip(text: string, width: number): string {
  if (widthOf(text) <= width) {
    return text;
  }
  let result = "";
  let used = 0;
  for (const c of characters(text)) {
    used += widthOf(c);
    if (used > width - 1) {
      break;
    }
    result += c;
  }
  return `${result}…`;
}

/** Splits a line at its spaces, so each part fits. `indent` goes before all but the first. */
export function wrap(text: string, width: number, indent = ""): string[] {
  const lines: string[] = [];
  let line = "";
  let used = 0;
  const room = Math.max(10, width);
  const next = () => {
    lines.push(line.trimEnd());
    line = indent;
    used = widthOf(indent);
  };
  // eslint-disable-next-line no-control-regex
  for (const part of text.replace(/\t/g, "    ").match(/\u001b\[[0-9;]*m|[^\s\u001b]+|\s+/g) ?? []) {
    if (part.startsWith("\u001b")) {
      line += part;
      continue;
    }
    const size = widthOf(part);
    if (used + size <= room) {
      line += part;
      used += size;
      continue;
    }
    if (!part.trim()) {
      next();
      continue;
    }
    if (used > widthOf(indent)) {
      next();
    }
    for (const c of characters(part)) { // a word longer than a line
      if (used + widthOf(c) > room) {
        next();
      }
      line += c;
      used += widthOf(c);
    }
  }
  lines.push(line);
  return lines;
}

/** The Markdown of an answer, a line at a time. */
export class Markdown {
  private inCode = false;

  /** `peek`: the line is not complete yet. */
  line(text: string, width: number, peek = false): string[] {
    if (/^\s*```/.test(text)) {
      if (!peek) {
        this.inCode = !this.inCode;
      }
      return [grey(text.trim().replace(/^```/, "─── ").trimEnd())];
    }
    if (this.inCode) {
      return wrap(text, width - 2).map((l) => `  ${cyan(l)}`);
    }
    const heading = /^#{1,6}\s+(.*)/.exec(text);
    if (heading) {
      return wrap(bold(heading[1].replace(/\*\*/g, "")), width);
    }
    const item = /^(\s*)(?:[-*+]|(\d+[.)]))\s+(.*)/.exec(text);
    if (item) {
      const mark = `${item[1]}${item[2] ?? "•"} `;
      return wrap(mark + inline(item[3]), width, " ".repeat(mark.length));
    }
    return wrap(inline(text), width);
  }
}

const inline = (text: string) => text
  .split(/(`[^`]+`)/)
  .map((part) => (/^`[^`]+`$/.test(part) ? cyan(part.slice(1, -1)) : part.replace(/\*\*([^*]+)\*\*/g, (_, strong: string) => bold(strong))))
  .join("");

/** The lines that change in a file, with their numbers and some around them. */
export function diffLines(path: string, before: string | undefined, after: string | undefined, width: number): { lines: string[]; added: number; removed: number } {
  const lines: string[] = [];
  let [added, removed, old, now] = [0, 0, 0, 0];
  const text = unifiedDiff(path, before, after);
  const body = text.indexOf("\n@@");
  for (const line of body < 0 ? [] : text.slice(body + 1).trimEnd().split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      if (lines.length) {
        lines.push(grey("     ⋮"));
      }
      [old, now] = [Number(hunk[1]), Number(hunk[2])];
      continue;
    }
    const kind = line[0];
    const number = kind === "-" ? old : now;
    old += kind === "+" ? 0 : 1;
    now += kind === "-" ? 0 : 1;
    added += Number(kind === "+");
    removed += Number(kind === "-");
    const paint = kind === "+" ? green : kind === "-" ? red : kind === "\\" ? grey : (s: string) => s;
    wrap(line.slice(1), width - 9).forEach((part, i) => lines.push(`${grey((i ? "" : String(number)).padStart(5))} ${paint(`${kind} ${part}`)}`));
  }
  return { lines, added, removed };
}

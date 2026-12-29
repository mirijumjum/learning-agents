// What the model needs of a file to say what should change next: the lines around the cursor and, of the rest, those that
// have to do with what has just been changed.
import type { RecentEdit } from "./models";

/** A file shorter than this goes whole. */
const WHOLE = 6000;
const MAX_CHARS = 12_000;
/** Lines on each side of the cursor, and of a line that has to do with the change. */
const NEAR = 40;
const AROUND = 2;
/** Stands for the lines that are left out. */
export const GAP = "[...]";

export interface FileParts {
  text: string;
  /** Which line of the file each line of `text` is. Undefined: a gap. */
  lines: Array<number | undefined>;
}

const wordsOf = (text: string) => new Set(text.match(/[\p{L}_][\p{L}\p{N}_]{2,}/gu));

/** How much a line has to do with an edit: it uses a name that is gone, one that is new, or another of the same line. */
function scorer({ before, after }: RecentEdit): (line: string) => number {
  const was = wordsOf(before);
  const is = wordsOf(after);
  const gone = [...was].filter((word) => !is.has(word));
  const added = [...is].filter((word) => !was.has(word));
  const kept = [...was].filter((word) => is.has(word));
  return (line) => {
    const words = wordsOf(line);
    return gone.some((w) => words.has(w)) ? 3 : added.some((w) => words.has(w)) ? 2 : kept.some((w) => words.has(w)) ? 1 : 0;
  };
}

/** `caret` is a line, from 0; `edit`, the latest change. */
export function partsFor(text: string, caret: number, edit: RecentEdit): FileParts {
  const all = text.split("\n");
  if (text.length <= WHOLE) {
    return { text, lines: all.map((_, i) => i) };
  }
  const chosen = new Set<number>();
  let room = MAX_CHARS;
  const take = (line: number): boolean => {
    if (line >= 0 && line < all.length && !chosen.has(line)) {
      if (all[line].length + 1 > room) {
        return false;
      }
      room -= all[line].length + 1;
      chosen.add(line);
    }
    return true;
  };
  for (let away = 0; away <= NEAR && take(caret - away) && take(caret + away); away++);
  const score = scorer(edit);
  const related = all.map((line, i) => ({ i, score: score(line) })).filter((l) => l.score > 0)
    .sort((a, b) => b.score - a.score || Math.abs(a.i - caret) - Math.abs(b.i - caret) || a.i - b.i);
  for (const { i } of related) {
    let fits = true;
    for (let line = i - AROUND; line <= i + AROUND; line++) {
      fits = take(line) && fits;
    }
    if (!fits) {
      break;
    }
  }
  const lines: Array<number | undefined> = [];
  let last = -1;
  for (const line of [...chosen].sort((a, b) => a - b)) {
    if (line > last + 1) {
      lines.push(undefined);
    }
    lines.push(line);
    last = line;
  }
  if (last < all.length - 1) {
    lines.push(undefined);
  }
  return { text: lines.map((line) => (line === undefined ? GAP : all[line])).join("\n"), lines };
}

/** The line of the file where some lines of the parts are, if they are together there too. */
export function lineIn({ lines }: FileParts, first: number, count: number): number | undefined {
  const start = lines[first];
  return start !== undefined && lines[first + count - 1] === start + count - 1 ? start : undefined;
}

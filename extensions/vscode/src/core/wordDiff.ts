// What changes inside the lines of a modified block: which old line each new line comes from, and which
// words are different.

/** A piece of a new line: characters [start, end). */
export interface Piece {
  start: number;
  end: number;
}

export interface LineChange {
  /** The old line this one replaces, or undefined if it is new. */
  old: string | undefined;
  /** The words of the new line that are not in the old one; empty if only something was taken out. */
  pieces: Piece[];
  /** Where the old line starts to be different. */
  oldAt: number;
}

const MAX_PAIRS = 4000; // lines × lines: beyond it, lines are paired in order
const MAX_TOKENS = 400;
/** Less alike than this, a line is not "changed" but another one. */
const ALIKE = 0.4;

const tokens = (line: string) => line.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];

/** The longest common subsequence of two lists, as marks on each one. */
function common(a: string[], b: string[]): { inA: boolean[]; inB: boolean[] } {
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const inA = a.map(() => false);
  const inB = b.map(() => false);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      inA[i++] = true;
      inB[j++] = true;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return { inA, inB };
}

/** How much two lines share, from 0 to 1, wherever it is. Words count double: most lines share their signs. */
function likeness(a: string, b: string): number {
  const words = (line: string) => tokens(line).filter((x) => x.trim());
  const left = words(a);
  const right = words(b);
  if (!left.length || !right.length) {
    return left.length === right.length ? 1 : 0;
  }
  const weight = (w: string) => (/[\p{L}\p{N}_]/u.test(w) ? 2 : 1);
  const total = [...left, ...right].reduce((sum, w) => sum + weight(w), 0);
  const counts = new Map<string, number>();
  left.forEach((w) => counts.set(w, (counts.get(w) ?? 0) + 1));
  let shared = 0;
  for (const w of right) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      shared += weight(w);
      counts.set(w, n - 1);
    }
  }
  return (2 * shared) / total;
}

/** For every new line, the index of the old line it comes from (in order), or -1. */
function pair(oldLines: string[], newLines: string[]): number[] {
  const n = oldLines.length;
  const m = newLines.length;
  if (n * m > MAX_PAIRS) {
    return newLines.map((line, j) => (j < n && likeness(oldLines[j], line) >= ALIKE ? j : -1));
  }
  const width = m + 1;
  const alike = oldLines.map((a) => newLines.map((b) => likeness(a, b)));
  const best = new Float64Array((n + 1) * width);
  const take = (i: number, j: number) => (alike[i][j] >= ALIKE ? alike[i][j] + best[(i + 1) * width + j + 1] : -1);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i * width + j] = Math.max(best[(i + 1) * width + j], best[i * width + j + 1], take(i, j));
    }
  }
  const pairs = newLines.map(() => -1);
  for (let i = 0, j = 0; i < n && j < m;) {
    const value = best[i * width + j];
    if (value === take(i, j)) {
      pairs[j++] = i++;
    } else if (value === best[(i + 1) * width + j]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

function compare(before: string, after: string): LineChange {
  const a = tokens(before);
  const b = tokens(after);
  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) {
    return { old: before, pieces: [{ start: 0, end: after.length }], oldAt: 0 };
  }
  const { inA, inB } = common(a, b);
  const pieces: Piece[] = [];
  let at = 0;
  b.forEach((token, i) => {
    const end = at + token.length;
    const last = pieces.at(-1);
    if (!inB[i]) {
      // Words changed one after another are one piece, with the spaces between them.
      if (last && !after.slice(last.end, at).trim()) {
        last.end = end;
      } else {
        pieces.push({ start: at, end });
      }
    }
    at = end;
  });
  const first = inA.indexOf(false);
  return { old: before, pieces, oldAt: first < 0 ? 0 : a.slice(0, first).join("").length };
}

/** What happened to every new line of a modified block. */
export function changedWords(oldLines: string[], newLines: string[]): LineChange[] {
  return pair(oldLines, newLines).map((i, j) => (i < 0 ? { old: undefined, pieces: [], oldAt: 0 } : compare(oldLines[i], newLines[j])));
}

/** At most `max` characters of a line, those around `at`, without its indentation. */
export function around(line: string, at: number, max = 60): string {
  const text = line.trim();
  if (text.length <= max) {
    return text;
  }
  const from = Math.max(0, Math.min(at - (line.length - line.trimStart().length) - Math.floor(max / 3), text.length - max));
  return `${from ? "…" : ""}${text.slice(from, from + max)}${from + max < text.length ? "…" : ""}`;
}

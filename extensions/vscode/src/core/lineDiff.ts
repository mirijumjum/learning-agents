import { normalize } from "./workspace";

export type DiffOp = { kind: " " | "+" | "-"; text: string };

const MAX_CELLS = 6_000_000; // beyond this, the text is first split at the lines that appear once on each side

function lines(text: string | undefined): string[] {
  if (text === undefined || text === "") {
    return [];
  }
  return normalize(text).replace(/\n$/, "").split("\n");
}

/**
 * Line diff: the longest common subsequence, after trimming the common head and tail. Long texts are first
 * split at the lines they surely share (patience diff), so two small changes far apart stay two changes.
 */
export function diffLines(before: string | undefined, after: string | undefined): DiffOp[] {
  const ops: DiffOp[] = [];
  diffInto(ops, lines(before), lines(after));
  return ops;
}

function diffInto(ops: DiffOp[], a: string[], b: string[]): void {
  const push = (kind: DiffOp["kind"], texts: string[]) => {
    for (const text of texts) {
      ops.push({ kind, text });
    }
  };
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  push(" ", a.slice(0, start));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if ((midA.length + 1) * (midB.length + 1) <= MAX_CELLS) {
    longestCommon(ops, midA, midB);
  } else {
    const shared = anchors(midA, midB);
    if (!shared.length) {
      push("-", midA);
      push("+", midB);
    } else {
      let i = 0;
      let j = 0;
      for (const [x, y] of shared) {
        diffInto(ops, midA.slice(i, x), midB.slice(j, y));
        push(" ", [midA[x]]);
        i = x + 1;
        j = y + 1;
      }
      diffInto(ops, midA.slice(i), midB.slice(j));
    }
  }
  push(" ", a.slice(endA));
}

/** Pairs of positions of the lines that appear exactly once in both texts, as many as keep their order. */
function anchors(a: string[], b: string[]): Array<[number, number]> {
  const once = (texts: string[]) => {
    const at = new Map<string, number>();
    texts.forEach((text, i) => at.set(text, at.has(text) ? -1 : i));
    return at;
  };
  const inA = once(a);
  const inB = once(b);
  const pairs: Array<[number, number]> = [];
  for (const [text, i] of inA) {
    const j = inB.get(text);
    if (i >= 0 && j !== undefined && j >= 0) {
      pairs.push([i, j]);
    }
  }
  pairs.sort((p, q) => p[0] - q[0]);
  // Longest increasing run of positions in b: ends[k] is the pair that best ends a run of k + 1.
  const ends: number[] = [];
  const previous = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, j], index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]][1] < j) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    if (low > 0) {
      previous[index] = ends[low - 1];
    }
    ends[low] = index;
  });
  const run: Array<[number, number]> = [];
  for (let index = ends.at(-1) ?? -1; index >= 0; index = previous[index]) {
    run.push(pairs[index]);
  }
  return run.reverse();
}

function longestCommon(ops: DiffOp[], a: string[], b: string[]): void {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", text: a[i] });
      i++;
      j++;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      ops.push({ kind: "-", text: a[i++] });
    } else {
      ops.push({ kind: "+", text: b[j++] });
    }
  }
  while (i < n) {
    ops.push({ kind: "-", text: a[i++] });
  }
  while (j < m) {
    ops.push({ kind: "+", text: b[j++] });
  }
}

export function countChanges(ops: DiffOp[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.kind === "+") {
      added++;
    } else if (op.kind === "-") {
      removed++;
    }
  }
  return { added, removed };
}

/** A unified diff with `context` lines around each change, as git prints it. */
export function unifiedDiff(relative: string, before: string | undefined, after: string | undefined, context = 3): string {
  const ops = diffLines(before, after);
  if (!ops.some((op) => op.kind !== " ")) {
    return "";
  }
  const header = `diff --git a/${relative} b/${relative}\n` +
    `--- ${before === undefined ? "/dev/null" : `a/${relative}`}\n+++ ${after === undefined ? "/dev/null" : `b/${relative}`}\n`;
  const hunks: string[] = [];
  let index = 0;
  while (index < ops.length) {
    while (index < ops.length && ops[index].kind === " ") {
      index++;
    }
    if (index >= ops.length) {
      break;
    }
    const from = Math.max(0, index - context);
    let to = index;
    // Extend the hunk while the next change is within 2*context unchanged lines.
    for (;;) {
      while (to < ops.length && ops[to].kind !== " ") {
        to++;
      }
      let gap = to;
      while (gap < ops.length && ops[gap].kind === " " && gap - to < 2 * context) {
        gap++;
      }
      if (gap < ops.length && ops[gap].kind !== " ") {
        to = gap;
        continue;
      }
      to = Math.min(ops.length, to + context);
      break;
    }
    let oldStart = 1;
    let newStart = 1;
    for (let k = 0; k < from; k++) {
      if (ops[k].kind !== "+") oldStart++;
      if (ops[k].kind !== "-") newStart++;
    }
    const slice = ops.slice(from, to);
    const oldCount = slice.filter((op) => op.kind !== "+").length;
    const newCount = slice.filter((op) => op.kind !== "-").length;
    hunks.push(
      `@@ -${oldCount === 0 ? oldStart - 1 : oldStart},${oldCount} +${newCount === 0 ? newStart - 1 : newStart},${newCount} @@\n` +
        slice.map((op) => `${op.kind}${op.text}\n`).join(""),
    );
    index = to;
  }
  return header + hunks.join("");
}

import { normalize } from "./workspace";

export type DiffOp = { kind: " " | "+" | "-"; text: string };

const MAX_CELLS = 6_000_000; // beyond this, the whole file is shown as replaced

function lines(text: string | undefined): string[] {
  if (text === undefined || text === "") {
    return [];
  }
  return normalize(text).replace(/\n$/, "").split("\n");
}

/** Line diff by longest common subsequence (after trimming the common head and tail). */
export function diffLines(before: string | undefined, after: string | undefined): DiffOp[] {
  const a = lines(before);
  const b = lines(after);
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
  const head: DiffOp[] = a.slice(0, start).map((text) => ({ kind: " ", text }));
  const tail: DiffOp[] = a.slice(endA).map((text) => ({ kind: " ", text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  let middle: DiffOp[];
  if ((n + 1) * (m + 1) > MAX_CELLS) {
    middle = [...midA.map((text) => ({ kind: "-" as const, text })), ...midB.map((text) => ({ kind: "+" as const, text }))];
  } else {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] = midA[i] === midB[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    middle = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        middle.push({ kind: " ", text: midA[i] });
        i++;
        j++;
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        middle.push({ kind: "-", text: midA[i++] });
      } else {
        middle.push({ kind: "+", text: midB[j++] });
      }
    }
    while (i < n) {
      middle.push({ kind: "-", text: midA[i++] });
    }
    while (j < m) {
      middle.push({ kind: "+", text: midB[j++] });
    }
  }
  return [...head, ...middle, ...tail];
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

// What the developer always corrects in the changes they accept ("var" becomes "int"), to offer it as a rule of the
// project. It is found here, with no model, and stays on this computer until they say yes.
import { diffLines } from "./lineDiff";
import { normalize } from "./workspace";

export interface Correction {
  from: string;
  to: string;
}

/** Those of one file of one proposal. */
export interface Corrected {
  proposal: string;
  path: string;
  found: Correction[];
}

export interface Lesson extends Correction {
  times: number;
}

const MAX_TEXT = 60;
const KEPT = 100;
/** The same correction this many times, in this many proposals, is a habit. */
const TIMES = 3;
const PROPOSALS = 2;

const tokens = (line: string) => line.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
export const lessonKey = ({ from, to }: Correction) => `${from}\n${to}`;

/** What one line was changed to in another, if it is a single piece with words. */
function correctionOf(before: string, after: string): Correction | undefined {
  const a = tokens(before);
  const b = tokens(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) {
    end++;
  }
  const from = a.slice(start, a.length - end).join("").trim();
  const to = b.slice(start, b.length - end).join("").trim();
  const word = /[\p{L}_]/u;
  const kept = [...a.slice(0, start), ...a.slice(a.length - end)].some((token) => word.test(token));
  return kept && word.test(from) && word.test(to) && from.length <= MAX_TEXT && to.length <= MAX_TEXT ? { from, to } : undefined;
}

/** What was corrected in the lines that a proposal wrote: `before` is the file without it, `accepted` with it, and `now` as the developer left it. */
export function correctionsIn(before: string | undefined, accepted: string, now: string): Correction[] {
  const own = new Set(diffLines(before, accepted).filter((op) => op.kind === "+").map((op) => op.text));
  const found: Correction[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const pair = () => {
    if (removed.length === added.length) { // line by line: otherwise it was written again
      removed.forEach((line, i) => {
        const correction = own.has(line) ? correctionOf(line, added[i]) : undefined;
        if (correction) {
          found.push(correction);
        }
      });
    }
    removed = [];
    added = [];
  };
  for (const op of diffLines(normalize(accepted), normalize(now))) {
    if (op.kind === " ") {
      pair();
    } else {
      (op.kind === "-" ? removed : added).push(op.text);
    }
  }
  pair();
  return found;
}

/** Keeps what was corrected in a file, in place of what was known of it for that proposal. */
export function keepCorrected(all: Corrected[], one: Corrected): Corrected[] {
  const others = all.filter((c) => c.proposal !== one.proposal || c.path !== one.path);
  return one.found.length ? [...others, one].slice(-KEPT) : others;
}

/** The correction that is a habit and was not offered yet. */
export function lessonIn(all: Corrected[], answered: string[]): Lesson | undefined {
  const seen = new Map<string, Lesson & { proposals: Set<string> }>();
  for (const { proposal, found } of all) {
    for (const correction of found) {
      const key = lessonKey(correction);
      const lesson = seen.get(key) ?? { ...correction, times: 0, proposals: new Set<string>() };
      lesson.times++;
      lesson.proposals.add(proposal);
      seen.set(key, lesson);
    }
  }
  // Somebody who corrects it both ways has no habit.
  const found = [...seen.values()].filter((l) => l.times >= TIMES && l.proposals.size >= PROPOSALS && !answered.includes(lessonKey(l)) && !seen.has(lessonKey({ from: l.to, to: l.from })));
  const best = found.sort((a, b) => b.times - a.times)[0];
  return best && { from: best.from, to: best.to, times: best.times };
}

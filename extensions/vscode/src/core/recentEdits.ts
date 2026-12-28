// What the developer has just changed by hand, for the model to guess what comes next. Only in memory.
import { diffLines } from "./lineDiff";
import type { RecentEdit } from "./models";
import { normalize } from "./workspace";

/** What was changed longer ago says little about what comes next. */
const RECENT_MS = 5 * 60_000;
const MAX_FILES = 10;
const MAX_EDITS = 8;
const MAX_CHARS = 5000;
/** Longer than this it was pasted, generated or brought by Git. */
const MAX_LINES = 20;

interface Seen {
  /** The file at two moments: the older one is left behind when the newer is old enough. */
  older: { text: string; at: number };
  newer: { text: string; at: number };
  text: string;
  changedAt: number;
}

export class RecentEdits {
  private readonly files = new Map<string, Seen>();

  knows(path: string): boolean {
    return this.files.has(path);
  }

  /** A file as it is before it is changed: when it is opened, or looked at. */
  seen(path: string, text: string, now = Date.now()): void {
    if (!this.files.has(path)) {
      const moment = { text: normalize(text), at: now };
      this.files.set(path, { older: moment, newer: moment, text: moment.text, changedAt: 0 });
      this.forgetOldest();
    }
  }

  changed(path: string, text: string, now = Date.now()): void {
    const file = this.files.get(path);
    if (!file) {
      this.seen(path, text, now);
      return;
    }
    if (now - file.newer.at > RECENT_MS) {
      file.older = file.newer.at < file.changedAt && now - file.changedAt < RECENT_MS ? file.newer : { text: file.text, at: now };
      file.newer = { text: file.text, at: now };
    }
    file.text = normalize(text);
    file.changedAt = now;
  }

  /** What changed was not written by the developer (a proposal, a checkout), or nobody is following it. */
  forget(path: string): void {
    this.files.delete(path);
  }

  /** The latest edits, the oldest first. In the file of the cursor, the one nearest to `line` (from 0) goes last. */
  list(path: string, line: number, now = Date.now()): RecentEdit[] {
    const recent = [...this.files].filter(([, f]) => now - f.changedAt < RECENT_MS).sort(([a, x], [b, y]) => Number(a === path) - Number(b === path) || x.changedAt - y.changedAt);
    const edits = recent.flatMap(([name, file]) => {
      const found = editsBetween(file.older.text, file.text);
      if (name === path) {
        found.sort((a, b) => Math.abs(b.line - line) - Math.abs(a.line - line));
      }
      return found.map(({ before, after }) => ({ path: name, before, after }));
    });
    const kept: RecentEdit[] = [];
    let room = MAX_CHARS;
    for (const edit of edits.reverse()) {
      room -= edit.path.length + edit.before.length + edit.after.length;
      if (room < 0 || kept.length === MAX_EDITS) {
        break;
      }
      kept.unshift(edit);
    }
    return kept;
  }

  private forgetOldest(): void {
    if (this.files.size > MAX_FILES) {
      const [oldest] = [...this.files].sort(([, a], [, b]) => Math.max(a.changedAt, a.newer.at) - Math.max(b.changedAt, b.newer.at))[0];
      this.files.delete(oldest);
    }
  }
}

/** The lines that changed together, and where they are now. */
function editsBetween(before: string, after: string): Array<{ line: number; before: string; after: string }> {
  const edits: Array<{ line: number; before: string[]; after: string[] }> = [];
  let line = 0;
  let open = false;
  for (const op of diffLines(before, after)) {
    if (op.kind === " ") {
      open = false;
      line++;
      continue;
    }
    if (!open) {
      edits.push({ line, before: [], after: [] });
      open = true;
    }
    const edit = edits.at(-1)!;
    if (op.kind === "-") {
      edit.before.push(op.text);
    } else {
      edit.after.push(op.text);
      line++;
    }
  }
  return edits
    .filter((e) => e.before.length <= MAX_LINES && e.after.length <= MAX_LINES && (e.before.join("").trim() || e.after.join("").trim()))
    .map((e) => ({ line: e.line, before: e.before.join("\n"), after: e.after.join("\n") }));
}

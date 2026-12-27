import { diffLines } from "./lineDiff";

/**
 * A proposal shown inside the file. The document holds:
 *  - added lines (green): the new lines, in place;
 *  - deleted lines (red): the old lines, still there until the deletion is accepted;
 *  - modified lines (yellow): the new lines, in place; the old ones are kept here to put them back.
 * Accepting or rejecting a block gives the edit to make in the document.
 */
export type HunkKind = "add" | "delete" | "modify";

export interface Hunk {
  id: string;
  kind: HunkKind;
  /** First document line (0-based) of the block. */
  start: number;
  oldLines: string[];
  newLines: string[];
}

/** Replace the document lines [start, end) with `lines`. */
export interface LineEdit {
  start: number;
  end: number;
  lines: string[];
}

export function hunkLength(hunk: Hunk): number {
  return hunk.kind === "delete" ? hunk.oldLines.length : hunk.newLines.length;
}

let nextId = 1;

export class PreviewModel {
  readonly hunks: Hunk[] = [];
  /** The document's lines while the preview is shown (without the final line break). */
  readonly previewLines: string[];
  accepted = 0;
  rejected = 0;

  constructor(original: string, proposed: string) {
    const ops = diffLines(original, proposed);
    const lines: string[] = [];
    let i = 0;
    while (i < ops.length) {
      if (ops[i].kind === " ") {
        lines.push(ops[i].text);
        i++;
        continue;
      }
      const oldLines: string[] = [];
      const newLines: string[] = [];
      while (i < ops.length && ops[i].kind !== " ") {
        (ops[i].kind === "-" ? oldLines : newLines).push(ops[i].text);
        i++;
      }
      const kind: HunkKind = oldLines.length === 0 ? "add" : newLines.length === 0 ? "delete" : "modify";
      this.hunks.push({ id: `h${nextId++}`, kind, start: lines.length, oldLines, newLines });
      lines.push(...(kind === "delete" ? oldLines : newLines));
    }
    this.previewLines = lines;
  }

  get done(): boolean {
    return this.hunks.length === 0;
  }

  find(id: string): Hunk | undefined {
    return this.hunks.find((h) => h.id === id);
  }

  /** Keeps the block. Only a deletion changes the document (the red lines go). */
  accept(id: string): LineEdit | undefined {
    const hunk = this.take(id);
    if (!hunk) {
      return undefined;
    }
    this.accepted++;
    if (hunk.kind !== "delete") {
      return undefined;
    }
    this.shift(hunk.start, -hunk.oldLines.length);
    return { start: hunk.start, end: hunk.start + hunk.oldLines.length, lines: [] };
  }

  /** Puts the file back as it was for this block. */
  reject(id: string): LineEdit | undefined {
    const hunk = this.take(id);
    if (!hunk) {
      return undefined;
    }
    this.rejected++;
    if (hunk.kind === "delete") {
      return undefined;
    }
    const restored = hunk.kind === "add" ? [] : hunk.oldLines;
    this.shift(hunk.start, restored.length - hunk.newLines.length);
    return { start: hunk.start, end: hunk.start + hunk.newLines.length, lines: restored };
  }

  /** The document's lines without what is still to be decided. */
  withoutUndecided(lines: readonly string[]): string[] {
    const result = [...lines];
    for (const hunk of [...this.hunks].sort((a, b) => b.start - a.start)) {
      result.splice(hunk.start, hunkLength(hunk), ...hunk.oldLines);
    }
    return result;
  }

  /**
   * The developer edited the document: blocks after the edit move; a block the edit touches leaves the
   * preview as it is now (its lines stay, so it counts as accepted, except a deletion, which is kept).
   * Positions are 0-based; `insertedLines` is the number of line breaks in the new text.
   */
  externalChange(startLine: number, startChar: number, endLine: number, endChar: number, insertedLines: number): Hunk[] {
    const delta = insertedLines - (endLine - startLine);
    const dropped: Hunk[] = [];
    for (const hunk of [...this.hunks]) {
      const end = hunk.start + hunkLength(hunk);
      const pureInsertAtStart = startLine === endLine && startChar === endChar && startChar === 0 && startLine === hunk.start;
      if (endLine < hunk.start || pureInsertAtStart) {
        hunk.start += delta;
      } else if (startLine >= end) {
        continue;
      } else {
        this.take(hunk.id);
        if (hunk.kind === "delete") {
          this.rejected++;
        } else {
          this.accepted++;
        }
        dropped.push(hunk);
      }
    }
    return dropped;
  }

  private take(id: string): Hunk | undefined {
    const index = this.hunks.findIndex((h) => h.id === id);
    return index < 0 ? undefined : this.hunks.splice(index, 1)[0];
  }

  private shift(after: number, delta: number): void {
    for (const hunk of this.hunks) {
      if (hunk.start > after) {
        hunk.start += delta;
      }
    }
  }
}

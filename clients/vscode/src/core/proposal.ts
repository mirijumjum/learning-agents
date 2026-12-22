import type { Change, Proposal, ProposeRequest, Round, Selection, SourceFile } from "./models";
import { countChanges, diffLines, unifiedDiff } from "./lineDiff";
import { hash, isSensitive } from "./workspace";

export type ChangeStatus = "pending" | "applied" | "discarded" | "failed";

let nextId = 1;

/** One proposed change, measured against the file as it was when proposed (the baseline). */
export class PendingChange {
  readonly id = `c${nextId++}`;
  status: ChangeStatus = "pending";
  error: string | undefined;

  constructor(
    readonly change: Change,
    /** The file when the change was proposed, or undefined if it did not exist. */
    readonly baseline: string | undefined,
  ) {}

  get path(): string {
    return this.change.path;
  }

  get action(): Change["action"] {
    return this.change.action;
  }

  get after(): string | undefined {
    return this.change.action === "delete" ? undefined : this.change.content;
  }

  get sensitive(): boolean {
    return isSensitive(this.change.path);
  }

  counts(): { added: number; removed: number } {
    return countChanges(diffLines(this.baseline, this.after));
  }

  unifiedDiff(): string {
    return unifiedDiff(this.path, this.baseline, this.after);
  }

  /** Whether the file changed since the proposal (edited by hand, or another proposal applied). */
  conflicts(current: string | undefined): boolean {
    if (current === undefined || this.baseline === undefined) {
      return (current === undefined) !== (this.baseline === undefined);
    }
    return hash(current) !== hash(this.baseline);
  }
}

const key = (p: string) => p.toLowerCase();

/**
 * A conversation of proposals over some files. The baseline is what the editor had; each round is
 * sent the baseline plus the earlier, not discarded, proposals, so refinements build on them; the
 * changes shown are always measured against the baseline.
 */
export class ProposalConversation {
  private readonly rounds: Round[] = [];
  private readonly baseline = new Map<string, SourceFile>();
  private readonly working = new Map<string, SourceFile>();
  changes: PendingChange[] = [];
  lastSummary = "";

  constructor(
    public kind: string,
    files: SourceFile[],
    readonly selection: Selection | undefined,
  ) {
    for (const file of files) {
      this.baseline.set(key(file.path), { ...file });
      this.working.set(key(file.path), { ...file });
    }
  }

  get history(): readonly Round[] {
    return this.rounds;
  }

  get files(): SourceFile[] {
    return [...this.working.values()].map((f) => ({ ...f }));
  }

  request(instruction: string): ProposeRequest {
    return { instruction, kind: this.kind, files: this.files, selection: this.selection, history: [...this.rounds] };
  }

  /** Takes a proposal. Files it does not mention keep their earlier proposed content. */
  accept(instruction: string, proposal: Proposal): void {
    for (const change of proposal.changes) {
      if (change.action === "delete") {
        this.working.delete(key(change.path));
      } else {
        this.working.set(key(change.path), { path: change.path, content: change.content });
      }
    }
    this.lastSummary = proposal.summary;
    this.rounds.push({ instruction, summary: proposal.summary.slice(0, 1000) });
    if (this.rounds.length > 10) {
      this.rounds.shift(); // the server accepts at most 10 earlier rounds
    }
    this.changes = this.recompute();
  }

  /** The change was written: the editor now has it. */
  markApplied(pending: PendingChange): void {
    pending.status = "applied";
    if (pending.action === "delete") {
      this.baseline.delete(key(pending.path));
    } else {
      this.baseline.set(key(pending.path), { path: pending.path, content: pending.change.content });
    }
  }

  /**
   * The developer went through the change block by block in the file: what the file has now is the new
   * starting point for that file, in later rounds too.
   */
  settle(pending: PendingChange, finalContent: string, accepted: boolean): void {
    pending.status = accepted ? "applied" : "discarded";
    this.baseline.set(key(pending.path), { path: pending.path, content: finalContent });
    this.working.set(key(pending.path), { path: pending.path, content: finalContent });
  }

  /** Files added to the context after the conversation started: sent from the next round on. */
  include(files: SourceFile[]): void {
    for (const file of files) {
      if (!this.baseline.has(key(file.path)) && !this.working.has(key(file.path))) {
        this.baseline.set(key(file.path), { ...file });
        this.working.set(key(file.path), { ...file });
      }
    }
  }

  /** The developer does not want it: later rounds start from the baseline for that file. */
  discard(pending: PendingChange): void {
    pending.status = "discarded";
    const original = this.baseline.get(key(pending.path));
    if (original) {
      this.working.set(key(pending.path), { ...original });
    } else {
      this.working.delete(key(pending.path));
    }
  }

  private recompute(): PendingChange[] {
    const keys = [...new Set([...this.working.keys(), ...this.baseline.keys()])].sort();
    const changes: PendingChange[] = [];
    for (const k of keys) {
      const before = this.baseline.get(k);
      const after = this.working.get(k);
      if (before && after && hash(before.content) === hash(after.content)) {
        continue;
      }
      const path = (after ?? before)!.path;
      const change: Change = after === undefined
        ? { path, action: "delete", content: "", diff: "" }
        : { path, action: before === undefined ? "create" : "modify", content: after.content, diff: "" };
      changes.push(new PendingChange(change, before?.content));
    }
    return changes;
  }
}

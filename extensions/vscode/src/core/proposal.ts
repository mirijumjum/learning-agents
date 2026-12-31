import { DocumentChange, readBytes, sameBytes } from "./documents";
import type { Change, Proposal, ProposeRequest, Round, Selection, SourceFile } from "./models";
import { countChanges, diffLines, unifiedDiff } from "./lineDiff";
import { Risk, riskOf } from "./risk";
import { hash, isSensitive, toFull } from "./workspace";

type ChangeStatus = "pending" | "applied" | "discarded" | "failed";

let nextId = 1;

/** One proposed change, measured against the file as it was when proposed (the baseline). */
export class PendingChange {
  readonly id = `c${nextId++}`;
  status: ChangeStatus = "pending";
  error: string | undefined;
  /** Why it is not shown in its file, when it should be. */
  note: string | undefined;
  private known: Risk | undefined;

  constructor(
    readonly change: Change,
    /** The file when the change was proposed, or undefined if it did not exist. */
    readonly baseline: string | undefined,
    /** If it is not text: the whole file, before and after. */
    readonly document?: DocumentChange,
  ) {}

  /** Its size, if it is not text. */
  get size(): number | undefined {
    return this.document && (this.document.after ?? this.document.before)?.length;
  }

  /** Like `conflicts`, for a file that is not text. */
  documentConflicts(root: string): boolean {
    return !sameBytes(readBytes(toFull(root, this.path)), this.document?.before);
  }

  get path(): string {
    return this.change.path;
  }

  get action(): Change["action"] {
    return this.change.action;
  }

  get after(): string | undefined {
    return this.change.action === "delete" || this.document ? undefined : this.change.content;
  }

  get sensitive(): boolean {
    return isSensitive(this.change.path);
  }

  /** How closely it deserves to be looked at. */
  get risk(): Risk {
    return (this.known ??= riskOf(this.path, this.action, this.baseline, this.after));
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
const short = (summary: string) => summary.slice(0, 1000);

/**
 * A conversation of proposals over some files. The baseline is what the editor had; each round is
 * sent the baseline plus the earlier, not discarded, proposals, so refinements build on them; the
 * changes shown are always measured against the baseline.
 */
export class ProposalConversation {
  private readonly rounds: Round[] = [];
  /** What rounds said that the developer found no good: the model is not told again. */
  private readonly bad = new Set<string>();
  /** The files before the latest round, to take it back. */
  private before: Map<string, SourceFile> | undefined;
  private readonly baseline = new Map<string, SourceFile>();
  private readonly working = new Map<string, SourceFile>();
  /** Those still to be decided that are not text: the model never gets them. */
  private readonly documents = new Map<string, DocumentChange>();
  changes: PendingChange[] = [];
  lastSummary = "";

  constructor(
    public kind: string,
    files: SourceFile[],
    private selection: Selection | undefined,
    /** The open file: what the message is about unless it says otherwise. It is sent first. */
    private focus: string | undefined = files[0]?.path,
  ) {
    for (const file of files) {
      this.baseline.set(key(file.path), { ...file });
      this.working.set(key(file.path), { ...file });
    }
  }

  get history(): readonly Round[] {
    return this.rounds;
  }

  /** What is sent: the open file first. */
  get files(): SourceFile[] {
    const first = this.focus === undefined ? undefined : this.working.get(key(this.focus));
    const rest = [...this.working.values()].filter((f) => f !== first);
    return [...(first ? [first] : []), ...rest].map((f) => ({ ...f }));
  }

  request(instruction: string, guide?: string): ProposeRequest {
    return { instruction, kind: this.kind, files: this.files, selection: this.selection, history: this.rounds.map((r) => (this.bad.has(r.summary) ? { ...r, summary: "" } : r)), guide };
  }

  /** Files the model read by itself: it may change them, so they are now part of the conversation. */
  open(files: SourceFile[]): void {
    for (const file of files) {
      const k = key(file.path);
      if (!this.baseline.has(k) && !this.working.has(k)) {
        this.baseline.set(k, { ...file });
        this.working.set(k, { ...file });
      }
    }
  }

  /** Takes a proposal. Files it does not mention keep their earlier proposed content. */
  accept(instruction: string, proposal: Proposal): void {
    this.before = new Map(this.working);
    for (const change of proposal.changes) {
      if (change.action === "delete") {
        this.working.delete(key(change.path));
      } else {
        this.working.set(key(change.path), { path: change.path, content: change.content });
      }
    }
    for (const document of proposal.documents ?? []) {
      this.documents.set(key(document.path), document);
    }
    this.lastSummary = proposal.summary;
    this.rounds.push({ instruction, summary: short(proposal.summary) });
    if (this.rounds.length > 10) {
      this.rounds.shift(); // the server accepts at most 10 earlier rounds
    }
    this.changes = this.recompute();
  }

  /** Whether what a round said is any good. */
  judge(summary: string, good: boolean): void {
    if (good) {
      this.bad.delete(short(summary));
    } else {
      this.bad.add(short(summary));
    }
  }

  /** Takes back the latest round: what it proposed and is not decided goes, and what was proposed before it stays. */
  takeBack(): void {
    if (!this.before) {
      return;
    }
    for (const { path, status } of this.changes) {
      if (status === "pending") {
        const was = this.before.get(key(path));
        if (was) {
          this.working.set(key(path), was);
        } else {
          this.working.delete(key(path));
        }
      }
    }
    this.before = undefined;
    this.rounds.pop();
    this.changes = this.recompute();
  }

  /** The change was written: the editor now has it. */
  markApplied(pending: PendingChange): void {
    pending.status = "applied";
    if (pending.document) {
      this.documents.delete(key(pending.path));
      return;
    }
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

  /**
   * A new message: its files as the editor has them now, its selection and its open file replace those of
   * the earlier message. Of the earlier files only those with undecided changes stay.
   */
  follow(files: SourceFile[], selection: Selection | undefined, focus: string | undefined): void {
    const undecided = new Set([...this.baseline.keys(), ...this.working.keys()].filter((k) => this.differs(k)));
    const sent = new Set(files.map((f) => key(f.path)));
    for (const k of [...this.baseline.keys(), ...this.working.keys()]) {
      if (!sent.has(k) && !undecided.has(k)) {
        this.baseline.delete(k);
        this.working.delete(k);
      }
    }
    for (const file of files) {
      const k = key(file.path);
      this.baseline.set(k, { ...file });
      if (!undecided.has(k)) {
        this.working.set(k, { ...file });
      }
    }
    // Refining what is proposed for the same file, with nothing selected now, is still about those lines.
    const refining = focus !== undefined && this.selection !== undefined && key(this.selection.path) === key(focus) && undecided.has(key(focus));
    this.selection = selection ?? (refining ? this.selection : undefined);
    this.focus = focus;
  }

  private differs(k: string): boolean {
    const before = this.baseline.get(k);
    const after = this.working.get(k);
    return !before || !after || hash(before.content) !== hash(after.content);
  }

  /** The developer does not want it: later rounds start from the baseline for that file. */
  discard(pending: PendingChange): void {
    pending.status = "discarded";
    if (pending.document) {
      this.documents.delete(key(pending.path));
      return;
    }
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
      if (!this.differs(k)) {
        continue;
      }
      const path = (after ?? before)!.path;
      const change: Change = after === undefined
        ? { path, action: "delete", content: "", diff: "" }
        : { path, action: before === undefined ? "create" : "modify", content: after.content, diff: "" };
      changes.push(new PendingChange(change, before?.content));
    }
    for (const document of this.documents.values()) {
      changes.push(new PendingChange({ path: document.path, action: document.action, content: "", diff: "" }, undefined, document));
    }
    return changes;
  }
}

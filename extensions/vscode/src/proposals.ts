// The changes proposed in each chat: shown in the files block by block, written at once or only listed, and kept or
// discarded. Each chat has its own; only those of the open one are in the files.
import * as vscode from "vscode";
import type { ChatHistory, Entry } from "./core/history";
import { conflictsIn, hasMarks } from "./core/conflicts";
import { readBytes } from "./core/documents";
import { t } from "./core/i18n";
import type { Proposal } from "./core/models";
import { byRisk } from "./core/risk";
import { PendingChange, ProposalConversation } from "./core/proposal";
import { samePath, toFull } from "./core/workspace";
import { ProposalContentProvider, applyChange, applyDocument, confirmSensitive, openDocumentFile, readCurrent, showDiff } from "./editorOps";
import { ProposalMode, Task, describe, settings } from "./host";
import { InlinePreviews, Settled } from "./inlinePreview";
import { RoundSnapshots } from "./rounds";

/** The live proposal of a chat: the one that can still be decided and refined. */
interface Live {
  conversation: ProposalConversation;
  root: string;
  thread: string;
  /** The message of the chat that shows the current round. */
  entry: string;
  /** Numbers the conversations and their rounds, to know which proposal of the chat is the live one. */
  number: number;
  round: number;
  /** What goes back to the files when its chat is opened again. */
  hidden: PendingChange[];
  /** It arrived while another chat was open. */
  unseen: boolean;
}

interface NewProposal {
  conversation: ProposalConversation;
  instruction: string;
  proposal: Proposal;
  root: string;
  /** The file the developer had open. */
  active: string | undefined;
  looked: string[];
  mode: ProposalMode;
  /** Shown in the message; the agent has them in its own. */
  tokens?: number;
}

interface ProposalsHost {
  readonly history: ChatHistory;
  say(status: string, thread?: string): void;
  fail(error: string, thread?: string): void;
  notify(): void;
  guard(action: () => Promise<unknown>): Promise<void>;
  /** A change is in its file, by the developer's choice: the whole file before and after. */
  kept(entry: string, root: string, path: string, before: string | undefined, after: string | undefined): void;
  /** Every change of the round of a chat is decided, and some were kept. */
  decided(thread: string): void;
}

const isPending = (change: PendingChange) => change.status === "pending";

export class Proposals implements vscode.Disposable {
  readonly content = new ProposalContentProvider((id) => this.find(id)?.change);
  readonly inline: InlinePreviews;
  readonly snapshots: RoundSnapshots;
  private readonly live = new Map<string, Live>();
  private number = Date.now();
  /** Moving proposals in and out of the files, one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: ProposalsHost, storage: string) {
    this.snapshots = new RoundSnapshots(storage);
    this.inline = new InlinePreviews((settled) => this.settled(settled), () => host.notify(), () => settings().saveAfterApply, () => {
      const changes = this.changes;
      return { decided: changes.filter((c) => !isPending(c)).length, total: changes.length };
    });
  }

  dispose(): void {
    this.inline.dispose();
    this.content.dispose();
  }

  /** That of the open chat. */
  get current(): Live | undefined {
    return this.live.get(this.host.history.current.id);
  }

  get changes(): readonly PendingChange[] {
    return this.current?.conversation.changes ?? [];
  }

  of(thread: string): Live | undefined {
    return this.live.get(thread);
  }

  private find(id: string): { live: Live; change: PendingChange } | undefined {
    for (const live of this.live.values()) {
      const change = live.conversation.changes.find((c) => c.id === id);
      if (change) {
        return { live, change };
      }
    }
    return undefined;
  }

  private isOpen(thread: string): boolean {
    return thread === this.host.history.current.id;
  }

  private inOrder<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => undefined);
    return result;
  }

  // --- In and out of the files -----------------------------------------------------------------
  /** Takes out of the files what is proposed there, remembering it for `showAgain`. */
  withdraw(): Promise<void> {
    return this.inOrder(() => this.takeOut());
  }

  private async takeOut(): Promise<void> {
    for (const live of this.live.values()) {
      const shown = live.conversation.changes.filter((c) => this.inline.blocksLeft(c) !== undefined);
      live.hidden = shown.length ? shown : live.hidden;
    }
    await this.inline.withdrawAll();
  }

  /** Puts back in the files what was withdrawn from a chat, if it is the open one. */
  showAgain(thread: string): Promise<void> {
    return this.inOrder(async () => {
      const live = this.live.get(thread);
      if (live && this.isOpen(thread)) {
        await this.putBack(live);
      }
    });
  }

  private async putBack(live: Live): Promise<void> {
    const hidden = live.hidden.filter(isPending);
    live.hidden = [];
    for (const [i, change] of hidden.entries()) {
      await this.showQuietly(live, change, live.unseen && i === 0);
    }
    live.unseen = false;
  }

  /** Another chat was opened: its changes go to the files, instead of those of the one before. */
  chatOpened(): Promise<void> {
    return this.inOrder(async () => {
      await this.takeOut();
      const live = this.current;
      if (live) {
        await this.putBack(live);
      }
      this.host.notify();
    });
  }

  /** Forgets the proposal of a chat, or of all of them. */
  async drop(thread?: string): Promise<void> {
    await this.withdraw();
    if (thread === undefined) {
      this.live.clear();
    } else {
      this.live.delete(thread);
    }
    await this.chatOpened();
  }

  /** Takes back the latest round of a chat, which is going to be asked again. What was undecided before it stays. */
  async takeBack(thread: string): Promise<void> {
    await this.withdraw();
    const live = this.live.get(thread);
    const earlier = live && this.host.history.get(thread)?.entries.find((e) =>
      e.role === "assistant" && e.kind === "proposal" && e.conversation === live.number && e.round === live.round - 1);
    if (!live || !earlier) {
      this.live.delete(thread);
      return;
    }
    live.conversation.takeBack();
    live.round--;
    live.entry = earlier.id;
    live.hidden = live.hidden.length ? live.conversation.changes.filter(isPending) : [];
  }

  /** Shows a change in its file without asking anything; if it cannot, the panel says why and the rest go on. */
  private async showQuietly(live: Live, change: PendingChange, reveal: boolean): Promise<boolean> {
    if (change.document) {
      return false; // it is decided in the panel
    }
    try {
      return await this.inline.show(live.root, change, { ask: false, focus: false, reveal });
    } catch (error) {
      change.note = t("Could not be shown in the file: {0}", describe(error));
      return false;
    }
  }

  // --- A new proposal ----------------------------------------------------------------------------
  /** A file the model takes for new but is there, and it never saw whole: writing it would lose what it has. */
  async overwritten(root: string, proposal: Proposal, seen: Array<{ path: string }>): Promise<string | undefined> {
    for (const change of proposal.changes) {
      const known = change.action !== "create" || seen.some((f) => samePath(f.path, change.path));
      if (!known && (await readCurrent(vscode.Uri.file(toFull(root, change.path)))) !== undefined) {
        return change.path;
      }
    }
    return undefined;
  }

  /** Makes a proposal the live one of its chat, and shows it as `mode` says. */
  async present(task: Task, { conversation, instruction, proposal, root, active, looked, mode, tokens }: NewProposal): Promise<void> {
    const before = this.live.get(task.thread);
    const refines = before?.conversation === conversation;
    if (before && !refines) {
      const left = before.conversation.changes.filter(isPending).map((c) => c.path);
      if (left.length && !samePath(before.root, root)) {
        task.reply({ role: "assistant", kind: "note", text: t("Withdrawn without deciding: {0} (from another repository).", left.join(", ")) });
      }
    }
    conversation.accept(instruction, proposal);
    if (settings().riskFirst) {
      conversation.changes = byRisk(conversation.changes);
    }
    const live: Live = {
      conversation, root, thread: task.thread, entry: "", hidden: [], unseen: !this.isOpen(task.thread),
      number: refines ? before.number : ++this.number, round: refines ? before.round + 1 : 1,
    };
    live.entry = task.reply({
      role: "assistant", kind: "proposal", summary: proposal.summary, conversation: live.number, round: live.round,
      files: conversation.changes.map((c) => ({ path: c.path, action: c.action, ...c.counts(), ...(c.document && { size: c.size }) })),
      ...(looked.length && { looked }), ...(tokens && { tokens }),
    }).id;
    this.live.set(task.thread, live);
    const conflicted = conversation.changes.filter((c) => c.baseline !== undefined && conflictsIn(c.baseline).length);
    const unresolved = conflicted.filter((c) => hasMarks(c.after ?? "")).map((c) => c.path);
    if (unresolved.length) {
      task.reply({ role: "assistant", kind: "note", text: t("Careful: there are still conflict marks in {0}. Write another message to finish it, or do it by hand.", unresolved.join(", ")) });
    } else if (conflicted.length && live.round === 1) {
      task.reply({ role: "assistant", kind: "note", text: t("When you have decided, save {0} and stage it (git add): that is how Git knows the conflict is resolved.", conflicted.map((c) => c.path).join(", ")) });
    }
    if (!conversation.changes.length) {
      task.say(t("No changes proposed."));
    } else if (mode === "auto" && !unresolved.length) {
      await this.writeAtOnce(task, live);
    } else {
      await this.inOrder(() => this.showNew(task, live, proposal, active, mode === "auto" ? "review" : mode));
    }
  }

  private async writeAtOnce(task: Task, live: Live): Promise<void> {
    const { changes } = live.conversation;
    for (const change of changes.filter((c) => c.action !== "delete" && !c.sensitive)) {
      await this.apply(change.id);
    }
    // Never written without the developer: it waits in the file, block by block.
    live.hidden = changes.filter((c) => c.action !== "delete" && c.sensitive);
    live.unseen = true;
    await this.showAgain(live.thread);
    const applied = changes.filter((c) => c.status === "applied").length;
    const left = changes.filter(isPending).length;
    task.say(left
      ? t("Accepted automatically in {0} file(s); {1} left for you to decide (sensitive or deleted files, or ones you said no to).", applied, left)
      : t("Accepted automatically in {0} file(s). Ctrl+Z undoes it in each file.", applied));
    this.roundDecided(live);
  }

  private async showNew(task: Task, live: Live, proposal: Proposal, active: string | undefined, mode: ProposalMode): Promise<void> {
    const { changes } = live.conversation;
    let visible = 0;
    if (mode === "review") {
      // Go to the open file's change, else to one of this round; those still undecided from before come last.
      const now = new Set(proposal.changes.map((c) => c.path.toLowerCase()));
      const rank = (c: PendingChange) => (c.path === active ? 0 : now.has(c.path.toLowerCase()) ? 1 : 2);
      const sorted = [...changes].sort((x, y) => rank(x) - rank(y));
      if (!this.isOpen(live.thread)) {
        live.hidden = sorted; // in the files when its chat is opened
        task.say(t("{0} file(s) with changes to decide.", changes.length));
        return;
      }
      for (const change of sorted) {
        if (await this.showQuietly(live, change, visible === 0)) {
          visible++;
        }
      }
      const first = changes.find((c) => isPending(c) && !c.document);
      if (!visible && first) {
        // Nothing can go in the files (deleted files, or sensitive ones with auto save): still show something.
        await this.host.guard(() => showDiff(live.root, first, this.content, true));
      }
    }
    if (changes.every((c) => c.document)) {
      task.say(t("{0} file(s) to decide: open them from here, and keep or discard each one.", changes.length));
      return;
    }
    task.say(visible
      ? t("The changes are in the file: green is added, red is removed, yellow is changed. Keep or discard each one there (Alt+Y / Alt+N), or everything here.")
      : t("{0} file(s) with changes. Check the diff and apply what you want; write another instruction to refine it.", changes.length));
  }

  // --- Deciding ------------------------------------------------------------------------------------
  /** Every block of a file was decided in the editor. */
  private settled({ pending, content, accepted, original }: Settled): void {
    const live = this.find(pending.id)?.live;
    if (!live) {
      return;
    }
    if (accepted) {
      this.keep(live, pending.path, original, content);
    }
    if (pending.action === "create" && !accepted) {
      live.conversation.discard(pending);
    } else {
      live.conversation.settle(pending, content, accepted);
    }
    this.host.say(accepted
      ? t("{0}: what you accepted stays in the file (Ctrl+Z undoes it).", pending.path)
      : t("{0} is as it was.", pending.path), live.thread);
    this.roundDecided(live);
    this.host.notify();
  }

  /** Remembers what a file was, to undo it, and what it is now. */
  private keep(live: Live, relative: string, before: string | undefined, after: string | undefined): void {
    this.snapshots.remember(live.entry, live.root, relative, before, after);
    this.host.kept(live.entry, live.root, relative, before, after);
  }

  private roundDecided({ conversation: { changes }, thread }: Live): void {
    if (changes.length && !changes.some(isPending) && changes.some((c) => c.status === "applied")) {
      this.host.decided(thread);
    }
  }

  async showDiff(id: string): Promise<void> {
    const found = this.find(id);
    if (found?.change.document) {
      await this.host.guard(() => openDocumentFile(found.live.root, found.change));
    } else if (found) {
      await this.host.guard(() => showDiff(found.live.root, found.change, this.content));
    }
  }

  /** Shows a change inside its file (or goes to it if it is already shown). */
  async showInFile(id: string): Promise<void> {
    const found = this.find(id);
    if (found?.change.document) {
      await this.showDiff(id);
    } else if (found && isPending(found.change)) {
      await this.host.guard(() => this.inline.show(found.live.root, found.change, { ask: true, focus: true, reveal: true }));
    }
  }

  async apply(id: string): Promise<void> {
    const { live, change } = this.find(id) ?? {};
    if (!live || !change || !isPending(change)) {
      return;
    }
    if (this.inline.blocksLeft(change) !== undefined) {
      await this.host.guard(() => this.inline.decideChange(change, true));
      return;
    }
    if (change.document) {
      await this.applyWhole(live, change);
      return;
    }
    try {
      const save = settings().saveAfterApply;
      const uri = vscode.Uri.file(toFull(live.root, change.path));
      const before = await readCurrent(uri);
      if (await applyChange(live.root, change, save, this.isOpen(live.thread))) {
        this.keep(live, change.path, before, await readCurrent(uri));
        live.conversation.markApplied(change);
        this.host.say(save ? t("Applied and saved: {0}.", change.path) : t("Applied: {0}. Save with Ctrl+S (Ctrl+Z undoes it).", change.path), live.thread);
      }
    } catch (error) {
      change.status = "failed";
      change.error = describe(error);
      this.host.fail(change.error, live.thread);
    }
    this.roundDecided(live);
    this.host.notify();
  }

  /** Keeps a file that is not text. If it cannot be written (it is open in another program), it can be tried again. */
  private async applyWhole(live: Live, change: PendingChange): Promise<void> {
    change.error = undefined;
    try {
      const before = readBytes(toFull(live.root, change.path)); // what is there now, even if it changed after the proposal
      if (await applyDocument(live.root, change)) {
        this.snapshots.rememberDocument(live.entry, live.root, { ...change.document!, before });
        live.conversation.markApplied(change);
        this.host.say(t("Applied and saved: {0}.", change.path), live.thread);
      }
    } catch (error) {
      change.error = describe(error);
      this.host.fail(change.error, live.thread);
    }
    this.roundDecided(live);
    this.host.notify();
  }

  async applyAll(): Promise<void> {
    for (const change of this.changes.filter(isPending)) {
      // Shown in its file or not, a sensitive one is never kept in bulk without a yes (applyChange asks for the rest).
      if (change.sensitive && this.inline.blocksLeft(change) !== undefined && !(await confirmSensitive(change))) {
        break;
      }
      await this.apply(change.id);
      if (isPending(change) && !change.error) {
        break; // the developer said no: stop asking
      }
    }
  }

  async discard(id: string): Promise<void> {
    const { live, change } = this.find(id) ?? {};
    if (!live || !change || !isPending(change)) {
      return;
    }
    if (this.inline.blocksLeft(change) !== undefined) {
      await this.host.guard(() => this.inline.decideChange(change, false));
      return;
    }
    live.conversation.discard(change);
    this.roundDecided(live);
    this.host.notify();
  }

  async discardAll(): Promise<void> {
    for (const change of this.changes.filter(isPending)) {
      await this.discard(change.id);
    }
    this.host.notify();
  }

  /** Puts back every file a round changed, as it was before the round. */
  async undoRound(entryId: string, ask = true): Promise<void> {
    const thread = this.host.history.threadOf(entryId)?.id;
    if (!thread || !this.snapshots.has(entryId)) {
      return;
    }
    await this.host.guard(async () => {
      const live = this.live.get(thread)?.entry === entryId;
      if (live) {
        await this.withdraw();
      }
      const count = await this.snapshots.undo(entryId, ask);
      if (count === undefined) {
        await this.showAgain(thread);
        return;
      }
      if (live) {
        this.live.delete(thread);
      }
      this.host.history.add({ role: "assistant", kind: "note", text: t("Round undone: {0} file(s) as they were (Ctrl+Z redoes it in each file).", count) }, new Date(), thread);
    });
  }

  // --- For the panel -------------------------------------------------------------------------------
  /** How many blocks of the open chat's proposal are still shown in files. */
  blocksLeft(): number {
    return this.changes.reduce((sum, c) => sum + (this.inline.blocksLeft(c) ?? 0), 0);
  }

  entryView(entry: Extract<Entry, { kind: "proposal" }>): { live: boolean; undo: boolean } {
    const live = this.current;
    return { live: Boolean(live) && entry.conversation === live!.number && entry.round === live!.round, undo: this.snapshots.has(entry.id) };
  }

  view() {
    return this.current && {
      changes: this.changes.map((c) => ({
        id: c.id, path: c.path, action: c.action, status: c.status, sensitive: c.sensitive, risk: settings().riskFirst ? c.risk : undefined, size: c.size, error: c.error ?? "", note: c.note ?? "",
        blocks: this.inline.blocksLeft(c) ?? null, ...c.counts(),
      })),
    };
  }
}

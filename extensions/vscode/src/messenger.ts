// Sends the messages of the developer, and sends them again: changed, after a failure or from an earlier step.
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { ReadContext } from "./contextFiles";
import type { Controller } from "./controller";
import { againText, answerText, conversationText, fitExtras, MAX_TEXT, openFileText, withContext } from "./core/context";
import { Entry, WaitingTask } from "./core/history";
import { t } from "./core/i18n";
import { readProjectNotes } from "./core/notes";
import { ratedKind } from "./core/ratings";
import { toFull } from "./core/workspace";
import { AGENT_MODES, type Mode, ModeId, MODES, modeText, QUICK_MODES } from "./host";

/** Extra context for one message, and how the chat names it. */
interface Attachment {
  extra: string;
  label: string;
  /** The message is about these files, instead of the open one and those added. */
  about?: { root: string; files: string[] };
}

/** A message as it is going to be sent. */
interface Outgoing {
  mode: Mode;
  /** What was typed, or what the command of the team stands for. */
  input: string;
  attach?: Attachment;
  again?: string;
}

/** A message that is already in its chat. */
interface Message extends Outgoing {
  id: string;
  thread: string;
  /** How the chat names what it brings besides files. */
  labels: string[];
  /** What the chat had before it. */
  earlier: Entry[];
}

/** The way of a message, from the box to the assistant or the queue of the agent. */
export class Messenger {
  /** The messages sent since VS Code opened, as they were written, to send them again. */
  readonly sent = new Map<string, { mode: ModeId; text: string; attach?: Attachment; again?: string }>();

  constructor(private readonly controller: Controller) {}

  /**
   * Sends a message in the mode of the tab or in another, or the command of the team it names ("/name ...").
   * `again` is what was wrong with its earlier answer.
   */
  async run(text: string, attach?: Attachment, wanted = this.controller.tabs.mode, again?: string): Promise<void> {
    const { tasks, tabs } = this.controller;
    if (!tasks.canStart()) {
      return;
    }
    const typed = text.trim();
    const command = typed.startsWith("/") && !attach ? await this.controller.pages.command(typed) : undefined;
    if (!tasks.canStart()) {
      return; // something else started meanwhile
    }
    const mode = MODES.find((m) => m.id === (command?.mode ?? wanted))!;
    const input = command?.text ?? typed;
    if (!input && !mode.optional) {
      tasks.fail(mode.id === "ask" ? t("Write the question.") : t("Describe what you want."));
      this.controller.notify();
      return;
    }
    if (!tabs.holds(mode.id)) {
      await tabs.show(AGENT_MODES.includes(mode.id) ? "agent" : "chat");
    }
    if (!this.canSend()) {
      return;
    }
    if (QUICK_MODES.includes(mode.id)) {
      tabs.chatMode = "edit"; // what is written next refines it
    }
    const message = this.write({ mode, input, attach, again }, typed, wanted);
    await this.send(message);
    await this.controller.flushCheck(message.thread);
  }

  /** Writes the message in the open chat, and keeps it to send it again. */
  private write(outgoing: Outgoing, typed: string, wanted: ModeId): Message {
    const { mode, attach, again } = outgoing;
    const { history } = this.controller;
    const labels = [...(attach ? [attach.label] : []), ...(again ? [t("what was wrong with the earlier answer")] : [])];
    const files = mode.id === "review" ? [] : attach?.about?.files ?? this.controller.context.names();
    const earlier = [...history.all];
    const { id } = history.add({ role: "user", mode: mode.id, text: typed || modeText(mode.id).label, files: [...files, ...labels] });
    this.controller.links.forget();
    this.sent.set(id, { mode: wanted, text: typed, attach, again });
    return { ...outgoing, id, thread: history.current.id, labels, earlier };
  }

  /** Gives a message to the assistant, or to the queue if it is for the agent. */
  private async send(message: Message): Promise<void> {
    const { mode, input, again, thread } = message;
    let waiting: WaitingTask | undefined;
    await this.controller.withBusy(mode.id === "agent" ? t("Preparing the task…") : modeText(mode.id).working, async (_, task) => {
      const { assistant } = this.controller;
      const client = await this.controller.ensureConnected();
      if (mode.id === "review") {
        await assistant.reviewChanges(client, task, withContext(input, [again ?? ""]));
        return;
      }
      const { context, full, files } = await this.gather(message, task.signal);
      if (mode.id === "agent") {
        waiting = { since: Date.now(), text: input, full, root: context.root, files, selection: context.selection, active: context.active };
        return;
      }
      const request = { text: input, full, context, guide: this.guideFor(context.root, input, files) };
      if (mode.id === "ask") {
        await assistant.answer(client, task, request);
      } else {
        await assistant.propose(client, task, mode.kind!, request);
      }
      this.controller.firstSteps.mark({ asked: true });
    });
    if (waiting) {
      await this.enqueue(thread, waiting);
    }
  }

  /** Reads everything that goes with a message, and says in the chat which files they were. */
  private async gather({ id, mode, input, attach, again, labels, earlier }: Message, signal: AbortSignal): Promise<{ context: ReadContext; full: string; files: string[] }> {
    const sources = this.controller.context;
    const asks = mode.id === "ask"; // a question may be about anything: it needs no file, nor a project
    const noneIsFine = asks || (this.controller.explores || mode.id === "agent" || sources.namesSomething(input)) && Boolean(input);
    const context = await sources.read(true, this.controller.connection.demo, noneIsFine, attach?.about, asks);
    const files = context.files.map((f) => f.path);
    this.controller.history.update(id, { root: context.root || undefined, files: [...files, ...labels] });
    const named = await sources.named(input, context.root, signal);
    const extras = fitExtras([again ?? "", openFileText(context.active), ...(attach ? [attach.extra] : []), ...named, ...sources.extras(context.problems)], MAX_TEXT - input.length);
    if (!attach) {
      // One that brings its own (the answer to apply, the output to fix) is about that and nothing else.
      extras.push(conversationText(earlier, MAX_TEXT - withContext(input, extras).length, !asks));
    }
    return { context, full: withContext(input, extras), files };
  }

  /** Leaves a task in the queue of the agent and waits until it ends. */
  private async enqueue(thread: string, waiting: WaitingTask): Promise<void> {
    const { history, queue, tabs, tasks } = this.controller;
    const started = queue.add(thread, waiting);
    if (history.get(thread)?.waiting && history.current.id === thread) {
      await tabs.show("agent"); // others go before: back to the list, to write another
      tasks.say(t("In the queue: it starts when there is room for it."));
      this.controller.notify();
    }
    await started;
  }

  /** Says something to the agent while it works in the open chat. */
  tell(text: string): void {
    if (text.trim()) {
      this.controller.agent.tell(this.controller.history.current.id, text.trim());
    }
  }

  guideFor(root: string, text: string, files: string[]): string | undefined {
    if (!root) {
      return undefined;
    }
    return [readProjectNotes(root), this.controller.guide.textFor(root, text, files)].filter(Boolean).join("\n\n") || undefined;
  }

  /** Whether the open conversation can take a message; if not, it says why. */
  canSend(): boolean {
    if (this.controller.history.current.waiting) {
      this.controller.tasks.fail(t("This task waits its turn. To change it, use the pencil of the message."));
      this.controller.notify();
      return false;
    }
    return this.controller.tasks.canStart();
  }

  /** The turn of a task of the queue: the files, as they are now. */
  async startTask(thread: string, { text, full, root, files, selection, active }: WaitingTask): Promise<void> {
    await this.controller.withBusy(modeText("agent").working, async (_, task) => {
      const client = await this.controller.ensureConnected();
      const context = { root, active, selection, problems: [], files: await this.controller.context.reread(root, files.map((path) => ({ path, content: "" }))) };
      await this.controller.assistant.work(client, task, { text, full, context, guide: this.guideFor(root, text, files) });
    }, thread);
    await this.controller.flushCheck(thread);
  }

  /** Takes a task out of the queue. It stays in the list, to send it again. */
  unqueue(thread: string): void {
    this.controller.queue.remove(thread);
    this.controller.history.add({ role: "assistant", kind: "note", text: t("Taken out of the queue.") }, new Date(), thread);
    this.controller.notify();
  }

  /** Gives the agent what is written in the box, or what the chat has talked about, with the chat itself. */
  async toAgent(text: string): Promise<void> {
    const chat = this.controller.history.current;
    const said = conversationText(chat.entries, MAX_TEXT);
    if (chat.agent || (!text.trim() && !said)) {
      await this.controller.tabs.setMode("agent");
      return;
    }
    await this.run(text.trim() || t("Do what we have talked about in the chat."), said ? { extra: said, label: t("the chat “{0}”", chat.title) } : undefined, "agent");
  }

  /** Changes a message already sent and sends it again: what came after it is deleted. */
  async resend(id: string, text: string): Promise<void> {
    const entry = this.controller.history.all.find((e) => e.id === id);
    const thread = this.controller.history.current;
    if (entry?.role !== "user" || entry.fixed || !this.controller.tasks.canStart() || !(await this.leaveRounds(id, true))) {
      return;
    }
    this.controller.queue.remove(thread.id);
    const attach = this.sent.get(id)?.attach;
    this.controller.history.removeFrom(id);
    await this.run(text, attach, entry.mode as ModeId);
  }

  /** The agent goes back to one of the steps of its task, to do something else from there. */
  async goBack(id: string, index: number, text: string): Promise<void> {
    const saved = this.controller.agent.at(id, index);
    const label = saved?.back?.points.at(-1)?.label;
    if (!saved || !text.trim() || !this.controller.history.all.some((e) => e.id === id) || !this.canSend() || !(await this.leaveRounds(id, false))) {
      return;
    }
    const thread = this.controller.history.current.id;
    this.controller.history.add({ role: "user", mode: "agent", text: `${t("Back to: {0}", label ?? "")}\n${text.trim()}`, files: saved.files, root: saved.root, fixed: true });
    this.controller.links.forget();
    await this.controller.withBusy(modeText("agent").working, async (_, task) => {
      await this.controller.assistant.work(await this.controller.ensureConnected(), task, { resume: saved, instead: text.trim() });
    });
    await this.controller.flushCheck(thread);
  }

  /**
   * What was proposed after a message is no longer wanted. If some of it is in the files already, the developer decides:
   * to undo it, or to keep it if `mayKeep`. Returns false if they change their mind. Without `drop`, what is only proposed stays.
   */
  async leaveRounds(id: string, mayKeep: boolean, drop = true): Promise<boolean> {
    const thread = this.controller.history.current.id;
    const after = this.controller.history.all.slice(this.controller.history.all.findIndex((e) => e.id === id));
    const written = after.filter((e) => e.role === "assistant" && e.kind === "proposal" && this.controller.proposals.snapshots.has(e.id));
    if (written.length) {
      const undo = t("Undo them");
      const keep = t("Keep them");
      const choice = await vscode.window.showWarningMessage(
        t("What came after this point changed your files. What do you want to do with those changes?"),
        { modal: true, detail: t("Undoing them puts the files back as they were. Your own later changes stay, unless they are in the same lines.") }, undo, ...(mayKeep ? [keep] : []),
      );
      if (choice === undefined) {
        return false;
      }
      if (choice === undo) {
        for (const round of written.reverse()) {
          await this.controller.proposals.undoRound(round.id, false);
        }
      }
    }
    if (drop) {
      await this.controller.proposals.drop(thread);
    }
    return true;
  }

  /** The latest message of the chat, if this is its answer and it can be asked again. */
  askedFor(answerId: string): Extract<Entry, { role: "user" }> | undefined {
    const all = this.controller.history.all;
    const question = [...all].reverse().find((e) => e.role === "user" && e.mode !== "check");
    return question?.role === "user" && !question.fixed && MODES.some((m) => m.id === question.mode)
      && all.indexOf(question) < all.findIndex((e) => e.id === answerId) && ratedKind(all, answerId) ? question : undefined;
  }

  /** Asks the latest message again because its answer was no good, saying why. The new answer takes its place. */
  async askAgain(answerId: string, reason: string, said: string): Promise<void> {
    const question = this.askedFor(answerId);
    if (!question || !this.controller.tasks.canStart()) {
      return;
    }
    const thread = this.controller.history.current.id;
    const agent = question.mode === "agent";
    if (!(await this.leaveRounds(question.id, true, agent))) {
      return;
    }
    const all = this.controller.history.all;
    const live = this.controller.proposals.of(thread);
    if (!agent && live && all.slice(all.indexOf(question)).some((e) => e.id === live.entry)) {
      await this.controller.proposals.takeBack(thread);
    }
    const before = this.sent.get(question.id);
    const mode = before?.mode ?? question.mode as ModeId;
    const text = before?.text ?? (question.text === modeText(mode).label ? "" : question.text);
    this.controller.queue.remove(thread);
    this.controller.history.removeFrom(question.id);
    await this.run(text, before?.attach, mode, againText(reason, said));
    await this.controller.proposals.showAgain(thread); // if nothing came, what was waiting from before goes back to the files
  }

  /** The agent's message of the open chat that stopped half way, if it can go on: nothing was asked after it. */
  stoppedRun(): string | undefined {
    const last = [...this.controller.history.all].reverse().find((e) => e.role === "user" ? e.mode !== "check" : e.kind === "agent");
    return !this.controller.isBusy && last?.role === "assistant" && this.controller.agent.canResume(last.id) ? last.id : undefined;
  }

  /** Goes on with what the agent was doing when it stopped, with all it knew. */
  async resume(): Promise<void> {
    const from = this.stoppedRun();
    const saved = from && this.controller.agent.stopped(from);
    if (!from || !saved || !this.controller.tasks.canStart()) {
      return;
    }
    const thread = this.controller.history.current.id;
    this.controller.history.add({ role: "user", mode: "agent", text: t("Go on from where it stopped"), files: saved.files, root: saved.root, fixed: true });
    this.controller.links.forget();
    await this.controller.withBusy(modeText("agent").working, async (_, task) => {
      await this.controller.assistant.work(await this.controller.ensureConnected(), task, { resume: saved, from });
    });
    await this.controller.flushCheck(thread);
  }

  /** The message that failed or was cancelled at the end of the chat, if it can be sent again. */
  failedMessage(): string | undefined {
    const all = this.controller.history.all;
    const last = all.at(-1);
    if (last?.role !== "assistant" || (last.kind !== "error" && last.kind !== "note")) {
      return undefined;
    }
    // Before it, at most the piece of the answer that had arrived.
    let at = all.length - 2;
    const before = all[at];
    if (before?.role === "assistant" && (before.kind === "answer" || (before.kind === "agent" && !this.controller.agent.canResume(before.id)))) {
      at--;
    }
    const message = all[at];
    return message?.role === "user" && this.sent.has(message.id) ? message.id : undefined;
  }

  /** Sends again the message that failed or was cancelled, in place of it. */
  async retry(): Promise<void> {
    const id = this.failedMessage();
    const message = id && this.sent.get(id);
    if (!id || !message || this.controller.isBusy) {
      return;
    }
    this.controller.history.removeFrom(id);
    this.sent.delete(id);
    await this.run(message.text, message.attach, message.mode, message.again);
  }

  /** The question an answer replies to, if the answer can be turned into a change. */
  questionOf(answerId: string): Extract<Entry, { role: "user" }> | undefined {
    const all = this.controller.history.all;
    const question = all[all.findIndex((e) => e.id === answerId) - 1];
    return question?.role === "user" && question.mode === "ask" ? question : undefined;
  }

  /** Proposes in the file the change an answer describes. */
  async doIt(answerId: string): Promise<void> {
    const answer = this.controller.history.find(answerId);
    const question = this.questionOf(answerId);
    if (this.controller.isBusy || !question || answer?.role !== "assistant" || answer.kind !== "answer") {
      return;
    }
    await this.controller.guard(() => this.openAsked(question.files[0]));
    this.controller.tabs.chatMode = "edit";
    await this.run(t("Make the change from your answer in the file."), { extra: answerText(question.text, answer.text), label: t("your answer") });
  }

  /** Goes back to the file a question was about, if another one is open now. */
  async openAsked(relative: string | undefined): Promise<void> {
    const start = this.controller.context.startPath();
    if (!relative || !start || this.controller.context.activeFile()?.relative === relative) {
      return;
    }
    const root = this.controller.context.root ?? this.controller.context.rootFor(start);
    if (!fs.existsSync(path.join(root, relative))) {
      return; // it is gone, or it was not a file (the output of a command)
    }
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(toFull(root, relative)), { preview: false });
    this.controller.context.lastEditor = editor;
    this.controller.context.includeActive = true;
  }
}

import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { Agent, AgentResult } from "./agent";
import { DiagnosticRequest, diagnosticMessage } from "./codeActions";
import { ContextFiles, ReadContext } from "./contextFiles";
import { Connection } from "./connection";
import { Conversations } from "./conversations";
import { MAX_TEXT, answerText, checkFailedText, conversationText, openFileText, withContext } from "./core/context";
import { ChatHistory, Entry, NewEntry } from "./core/history";
import { FileLink, findLinks, resolveLink } from "./core/links";
import { getLanguage, t } from "./core/i18n";
import { notesFile, readProjectNotes } from "./core/notes";
import type { Proposal, SourceFile, ToolCall } from "./core/models";
import { PendingChange, ProposalConversation } from "./core/proposal";
import { Tools, askWithTools } from "./core/toolLoop";
import { ApiError, CancelledError, DevFactoryApi } from "./core/serverClient";
import { MAX_CONTEXT_CHARS, gitDiff, samePath, toFull } from "./core/workspace";
import { ProposalContentProvider, applyChange, confirmSensitive, openAtLine, readCurrent, showDiff } from "./editorOps";
import { GitWriter } from "./gitWriter";
import { Host, MODES, ModeId, Prompt, PromptReply, ProposalMode, autonomy, describe, explainText, modeText, proposalMode, settings } from "./host";
import { InlinePreviews, Settled } from "./inlinePreview";
import { Jobs } from "./jobs";
import { ProjectCheck } from "./projectCheck";
import { ProjectGuide } from "./projectGuide";
import { describeCall, projectTools } from "./projectTools";
import { RoundSnapshots } from "./rounds";

export { MODES, describe } from "./host";
export type { ModeId, ProposalMode } from "./host";

const HISTORY_KEY = "devfactory.history";
/** The developer knows what the agent does when it does not ask. */
const UNATTENDED_KEY = "devfactory.unattendedAgreed";

/** Extra context for one message, and how the chat names it. */
interface Attachment {
  extra: string;
  label: string;
}

type Message = { type: string; [key: string]: unknown };

/** Everything the panel shows, and every action it offers. The parts live in their own modules. */
export class Controller implements Host, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  /** Messages for the panel other than its state (the @mention suggestions). */
  private readonly posted = new vscode.EventEmitter<Message>();
  readonly onDidPost = this.posted.event;
  readonly proposals: ProposalContentProvider;
  readonly history: ChatHistory;
  readonly context: ContextFiles;
  private readonly inline: InlinePreviews;
  private readonly conversations: Conversations;
  private readonly snapshots = new RoundSnapshots();
  private readonly check: ProjectCheck;
  private readonly guide: ProjectGuide;
  private readonly agent: Agent;
  private readonly git: GitWriter;
  private readonly jobs: Jobs;
  /** The messages sent since VS Code opened, as they were written, to send them again. */
  private readonly sent = new Map<string, { mode: ModeId; text: string; attach?: Attachment }>();
  /** The files named in each message, found once per message sent (looking for them reads the disk). */
  private readonly links = new Map<string, string[]>();
  private readonly statusItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];

  private readonly connection: Connection;

  mode: ModeId = "ask";
  /** The model may look at the project by itself. */
  private explore = vscode.workspace.getConfiguration("devfactory").get<boolean>("exploreProject", true);
  private busy: { label: string; abort: AbortController; /** The conversation its replies go to. */ thread: string } | undefined;
  private status = "";
  private error = "";
  /** What the running task needs to know from the developer. */
  private asking: { id: string; prompt: Prompt; resolve: (reply: PromptReply) => void } | undefined;
  /** Whether the panel is on screen, to say elsewhere that it needs an answer. */
  isPanelVisible: () => boolean = () => true;

  private conversation: ProposalConversation | undefined;
  /** The repository of the live proposal, and the chat it belongs to. */
  private proposalRoot: string | undefined;
  private proposalThread: string | undefined;
  /** The proposal message in the chat that the current round belongs to. */
  private proposalEntry: string | undefined;
  /** Run the project check as soon as nothing else is running. */
  private checkSoon = false;
  /** Numbers the conversations and their rounds, to know which proposal in the chat is the live one. */
  private conversationNumber = Date.now();
  private round = 0;

  constructor(private readonly extension: vscode.ExtensionContext) {
    this.proposals = new ProposalContentProvider((id) => this.conversation?.changes.find((c) => c.id === id));
    this.history = new ChatHistory(extension.workspaceState.get(HISTORY_KEY), (data) => void extension.workspaceState.update(HISTORY_KEY, data));
    this.context = new ContextFiles(this);
    this.connection = new Connection(this, extension.secrets, () => this.jobs?.stop());
    this.inline = new InlinePreviews((settled) => this.settled(settled), () => this.notify(), () => settings().saveAfterApply, () => {
      const changes = this.conversation?.changes ?? [];
      return { decided: changes.filter((c) => c.status !== "pending").length, total: changes.length };
    });
    this.conversations = new Conversations(this, (thread) => this.dropLiveConversation(thread));
    this.check = new ProjectCheck(this, this.context, () => (this.conversation && this.proposalRoot ? { root: this.proposalRoot, changes: this.conversation.changes } : undefined));
    this.guide = new ProjectGuide(this, this.context, this.connection, extension.globalState);
    this.agent = new Agent(this, extension.workspaceState);
    this.git = new GitWriter(this, this.context);
    this.jobs = new Jobs(this, this.context);
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    this.statusItem.command = "devfactory.openPanel";
    this.disposables.push(
      this.changed,
      this.posted,
      this.context,
      this.inline,
      this.jobs,
      this.statusItem,
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("devfactory.serverUrl") || event.affectsConfiguration("devfactory.demoMode")) {
          this.connection.disconnect();
          this.jobs.current = undefined;
          void this.connection.connect(true);
        }
      }),
    );
    this.updateStatusItem();
  }

  dispose(): void {
    this.busy?.abort.abort();
    this.disposables.forEach((d) => d.dispose());
  }

  // --- Host ----------------------------------------------------------------------------------------
  get isDemo(): boolean {
    return this.connection.demo;
  }

  say(status: string): void {
    this.status = status;
  }

  fail(error: string): void {
    this.error = error;
  }

  // --- Connection (see Connection) ----------------------------------------------------------------
  connect(quiet = false): Promise<boolean> {
    return this.connection.connect(quiet);
  }

  ensureConnected(): Promise<DevFactoryApi> {
    return this.connection.ensureConnected();
  }

  /** Human in the loop (decide every block in the file), auto (accept at once), or only the diff. */
  async setProposalMode(mode: string): Promise<void> {
    await vscode.workspace.getConfiguration("devfactory").update("proposalMode", proposalMode(mode), vscode.ConfigurationTarget.Global);
    this.status = proposalMode(mode) === "auto"
      ? t("Auto: changes are written at once (Ctrl+Z undoes them). Sensitive files wait for you.")
      : proposalMode(mode) === "review" ? t("Human in the loop: you decide every change in the file.") : t("Changes will only be shown as a diff.");
    this.notify();
  }

  /** Whether the agent asks for permission for each thing, or works without asking. */
  async setAgentPermissions(value: string): Promise<void> {
    if (autonomy(value) === "auto" && !this.extension.globalState.get<boolean>(UNATTENDED_KEY)) {
      const yes = t("Work without asking");
      const detail = t("The agent will change files, run commands and use your MCP servers by itself, and write the result into your files if the project's check passes.\n\nIt works in a separate copy, and commands that look risky (publishing, deleting outside the copy, downloading...) are refused. But that is a help, not a wall: a command runs with your user and can do what you can. Use it only with projects and models you trust.");
      if ((await vscode.window.showWarningMessage(t("Let the agent work without asking you?"), { modal: true, detail }, yes)) !== yes) {
        this.notify(); // the panel goes back to what it was
        return;
      }
      await this.extension.globalState.update(UNATTENDED_KEY, true);
    }
    await vscode.workspace.getConfiguration("devfactory").update("agentPermissions", autonomy(value), vscode.ConfigurationTarget.Global);
    this.status = autonomy(value) === "auto"
      ? t("Without asking: the agent works on its own and writes the result if the check passes. Sensitive files wait for you.")
      : t("Asking: the agent needs your yes for each change and command, and you decide on the result.");
    this.notify();
  }

  async forgetPermissions(): Promise<void> {
    await this.agent.forgetPermissions();
    void vscode.window.showInformationMessage(t("Patogramer will ask again for everything in this project."));
  }

  /** Opens what the agent wrote down about the project, to read or change it. */
  async openNotes(): Promise<void> {
    await this.guard(async () => {
      const start = this.context.startPath();
      if (!start) {
        throw new Error(t("Open a folder or a file of the repository first."));
      }
      await vscode.window.showTextDocument(vscode.Uri.file(notesFile(this.context.rootFor(start))));
    });
  }

  setDemo(on: boolean): Promise<void> {
    return this.connection.setDemo(on);
  }

  toggleDemo(): Promise<void> {
    return this.connection.setDemo(!settings().demo);
  }

  signIn(): Promise<void> {
    return this.connection.signIn();
  }

  signOut(): Promise<void> {
    return this.connection.signOut();
  }

  setApiToken(): Promise<void> {
    return this.connection.setApiToken();
  }

  // --- Context (see ContextFiles) --------------------------------------------------------------------
  addFiles(uris: vscode.Uri[], replace = false): Promise<void> {
    return this.context.addFiles(uris, replace);
  }

  pickFiles(): Promise<void> {
    return this.context.pickFiles();
  }

  addOpenFiles(): Promise<void> {
    return this.context.addOpenFiles();
  }

  // --- Running -----------------------------------------------------------------------------------
  setMode(mode: ModeId): void {
    if (MODES.some((m) => m.id === mode) && mode !== this.mode) {
      this.mode = mode;
      this.notify();
    }
  }

  async withBusy(label: string, action: (signal: AbortSignal) => Promise<void>, thread = this.history.current.id): Promise<void> {
    if (this.busy) {
      void vscode.window.showInformationMessage(t("Patogramer is already working: wait or press Cancel."));
      return;
    }
    const abort = new AbortController();
    this.busy = { label, abort, thread };
    this.error = "";
    this.status = "";
    this.notify();
    try {
      await action(abort.signal);
    } catch (error) {
      if (error instanceof CancelledError || abort.signal.aborted) {
        this.reply({ role: "assistant", kind: "note", text: t("Cancelled.") });
      } else {
        const text = describe(error);
        this.reply({ role: "assistant", kind: "error", text });
        if (error instanceof ApiError && error.needsSignIn) {
          this.connection.signInExpired(text);
        }
      }
    } finally {
      this.busy = undefined;
      this.notify();
      this.conversations.announceReply(thread);
    }
  }

  reply(entry: NewEntry): Entry {
    return this.history.add(entry, new Date(), this.busy?.thread);
  }

  /** Says what the running action is doing now. */
  private busyWith(label: string): void {
    if (this.busy) {
      this.busy.label = `${label}…`;
      this.notify();
    }
  }

  /** Asks in the chat; if the panel is not on screen, a notification says so. */
  prompt(prompt: Prompt, signal: AbortSignal): Promise<PromptReply> {
    return new Promise((resolve, reject) => {
      const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const end = () => {
        signal.removeEventListener("abort", cancel);
        this.asking = undefined;
        this.notify();
      };
      const cancel = () => {
        end();
        reject(new CancelledError());
      };
      if (signal.aborted) {
        reject(new CancelledError());
        return;
      }
      signal.addEventListener("abort", cancel, { once: true });
      this.asking = { id, prompt, resolve: (reply) => {
        end();
        resolve(reply);
      } };
      this.notify();
      if (!this.isPanelVisible()) {
        const open = t("Open");
        void vscode.window.showInformationMessage(t("Patogramer needs your answer: {0}", prompt.title), open).then((choice) => {
          if (choice === open) {
            void vscode.commands.executeCommand("devfactory.openPanel");
          }
        });
      }
    });
  }

  cancel(): void {
    this.busy?.abort.abort();
  }

  get isBusy(): boolean {
    return Boolean(this.busy);
  }

  /** Sends the text box with the current mode. */
  async run(text: string, attach?: Attachment): Promise<void> {
    const mode = MODES.find((m) => m.id === this.mode)!;
    const input = text.trim();
    if (this.busy) {
      void vscode.window.showInformationMessage(t("Patogramer is already working: wait or press Cancel."));
      return;
    }
    if (!input && !mode.optional) {
      this.error = mode.id === "ask" ? t("Write the question.") : t("Describe what you want.");
      this.notify();
      return;
    }
    const files = ["review", "job"].includes(mode.id) ? [] : this.context.names();
    if (attach) {
      files.push(attach.label);
    }
    const earlier = [...this.history.all];
    const message = this.history.add({ role: "user", mode: mode.id, text: input || modeText(mode.id).label, files });
    this.links.clear(); // files may have come and gone
    this.sent.set(message.id, { mode: mode.id, text: input, attach });
    await this.withBusy(modeText(mode.id).working, async (signal) => {
      const client = await this.ensureConnected();
      if (mode.id === "ask" || mode.id === "agent" || mode.kind) {
        const context = await this.context.read(true, this.connection.demo, this.explores || mode.id === "agent" ? Boolean(input) : mode.id === "ask" && this.guide.ready);
        const sentNames = context.files.map((f) => f.path);
        this.history.update(message.id, { root: context.root, files: attach ? [...sentNames, attach.label] : sentNames });
        const extras = [openFileText(context.active), ...(attach ? [attach.extra] : []), ...this.context.extras(context.problems)];
        if (!attach) {
          // One that brings its own (the answer to apply, the output to fix) is about that and nothing else.
          extras.push(conversationText(earlier, MAX_TEXT - withContext(input, extras).length, mode.id !== "ask"));
        }
        const guide = [readProjectNotes(context.root), this.guide.textFor(context.root, input, sentNames)].filter(Boolean).join("\n\n") || undefined;
        if (mode.id === "ask") {
          await this.answer(client, withContext(input, extras), context, guide, signal);
        } else if (mode.id === "agent") {
          await this.work(client, input, withContext(input, extras), context, guide, signal);
        } else {
          await this.propose(client, mode.kind!, input, withContext(input, extras), context, guide, signal);
        }
      } else if (mode.id === "review") {
        await this.reviewChanges(client, input, signal);
      } else {
        await this.jobs.start(client, input, signal);
      }
    });
    await this.flushCheck();
  }

  /** The message that failed or was cancelled at the end of the chat, if it can be sent again. */
  private failedMessage(): string | undefined {
    const all = this.history.all;
    const last = all.at(-1);
    if (last?.role !== "assistant" || (last.kind !== "error" && last.kind !== "note")) {
      return undefined;
    }
    // Before it, at most the piece of the answer that had arrived.
    let at = all.length - 2;
    const before = all[at];
    if (before?.role === "assistant" && before.kind === "answer") {
      at--;
    }
    const message = all[at];
    return message?.role === "user" && this.sent.has(message.id) ? message.id : undefined;
  }

  /** Sends again the message that failed or was cancelled, in place of it. */
  async retry(): Promise<void> {
    const id = this.failedMessage();
    const message = id && this.sent.get(id);
    if (!id || !message || this.busy) {
      return;
    }
    this.history.removeFrom(id);
    this.sent.delete(id);
    this.setMode(message.mode);
    await this.run(message.text, message.attach);
  }

  /** The repository and the attached files of the message an entry belongs to, to look up the files it names. */
  private filesOf(entry: Entry): { known: string[]; exists: (relative: string) => boolean; root: string } | undefined {
    const all = this.history.all;
    const question = all.slice(0, all.findIndex((e) => e.id === entry.id) + 1).reverse().find((e) => e.role === "user");
    const own = entry.role === "assistant" && entry.kind === "review" ? entry.root : undefined;
    const start = this.context.startPath();
    const root = own ?? (question?.role === "user" ? question.root : undefined) ?? this.context.root ?? (start && this.context.rootFor(start));
    if (!root) {
      return undefined;
    }
    const exists = (relative: string) => {
      try {
        return fs.statSync(toFull(root, relative)).isFile();
      } catch {
        return false; // no such file, or not one of the repository
      }
    };
    return { root, exists, known: question?.role === "user" ? question.files : [] };
  }

  /** The names in a message that open a file. */
  private linksOf(entry: Entry): string[] {
    const found = this.links.get(entry.id);
    if (found) {
      return found;
    }
    const text = entry.role === "user" ? "" : entry.kind === "answer" || entry.kind === "agent" ? entry.text : entry.kind === "proposal" || entry.kind === "review" ? entry.summary : "";
    const files = entry.role === "user" ? entry.files : [];
    const where = text || files.length ? this.filesOf(entry) : undefined;
    const links = where ? (files.length ? files.filter(where.exists) : findLinks(text, where.known, where.exists)) : [];
    this.links.set(entry.id, links);
    return links;
  }

  /** Opens a file named in a message, at its line. */
  async openLink(entryId: string, text: string): Promise<void> {
    const entry = this.history.all.find((e) => e.id === entryId);
    const where = entry && this.filesOf(entry);
    if (!where) {
      return;
    }
    await this.guard(async () => {
      const link: FileLink | undefined = resolveLink(text, where.known, where.exists);
      if (!link) {
        throw new Error(t("{0} is no longer there.", text));
      }
      await openAtLine(where.root, link.path, link.line);
    });
  }

  /** The question an answer replies to, if the answer can be turned into a change. */
  private questionOf(answerId: string): Extract<Entry, { role: "user" }> | undefined {
    const all = this.history.all;
    const question = all[all.findIndex((e) => e.id === answerId) - 1];
    return question?.role === "user" && question.mode === "ask" ? question : undefined;
  }

  /** Proposes in the file the change an answer describes. */
  async doIt(answerId: string): Promise<void> {
    const answer = this.history.find(answerId);
    const question = this.questionOf(answerId);
    if (this.busy || !question || answer?.role !== "assistant" || answer.kind !== "answer") {
      return;
    }
    await this.guard(() => this.openAsked(question.files[0]));
    this.setMode("edit");
    await this.run(t("Make the change from your answer in the file."), { extra: answerText(question.text, answer.text), label: t("your answer") });
  }

  /** Goes back to the file a question was about, if another one is open now. */
  private async openAsked(relative: string | undefined): Promise<void> {
    const start = this.context.startPath();
    if (!relative || !start || this.context.activeFile()?.relative === relative) {
      return;
    }
    const root = this.context.root ?? this.context.rootFor(start);
    if (!fs.existsSync(path.join(root, relative))) {
      return; // it is gone, or it was not a file (the output of a command)
    }
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(toFull(root, relative)), { preview: false });
    this.context.lastEditor = editor;
    this.context.includeActive = true;
  }

  /** The buttons of the welcome. */
  private async starter(action: string): Promise<void> {
    if (action === "explain") {
      this.setMode("ask");
      await this.run(explainText());
    } else if (action === "tests" || action === "review") {
      this.setMode(action);
      await this.run("");
    }
  }

  /** The server can pass on what the model wants to look at, and the developer lets it. */
  private get explores(): boolean {
    return this.explore && this.connection.streams && Boolean(this.connection.info?.features?.includes("tools"));
  }

  private tools(root: string, known: SourceFile[], onCall: (call: ToolCall) => void): Tools | undefined {
    return this.explores ? projectTools(root, this.connection.info?.tool_chars ?? 60_000, known, onCall) : undefined;
  }

  /** Answers a question; with a server that streams, the answer appears as it is written. */
  private async answer(client: DevFactoryApi, question: string, context: ReadContext, guide: string | undefined, signal: AbortSignal): Promise<void> {
    const request = { question, files: context.files, selection: context.selection, guide };
    const looked: string[] = [];
    if (!this.connection.streams) {
      const response = await client.ask(request, signal);
      this.reply({ role: "assistant", kind: "answer", text: response.answer });
      this.status = this.isDemo ? "" : t("{0} tokens.", response.tokens);
      return;
    }
    const entry = this.reply({ role: "assistant", kind: "answer", text: "", streaming: true });
    let text = "";
    let scheduled = false;
    const receive = (piece: string) => {
      text += piece;
      this.history.update(entry.id, { text }, false);
      if (!scheduled) {
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          this.notify();
        }, 50);
      }
    };
    try {
      const show = (call: ToolCall) => {
        looked.push(describeCall(call));
        this.history.update(entry.id, { looked: [...looked] }, false);
        this.notify();
      };
      const { reply, tokens } = await askWithTools((use) => {
        text = ""; // what it said before looking at something is not the answer
        this.history.update(entry.id, { text }, false);
        return client.askStream({ ...request, ...use }, receive, signal);
      }, this.tools(context.root, context.files, show), signal);
      this.history.update(entry.id, { text: reply.answer || text, streaming: false });
      this.status = this.isDemo ? "" : t("{0} tokens.", tokens);
    } catch (error) {
      if (text) {
        this.history.update(entry.id, { text, streaming: false });
      } else {
        this.history.removeEntry(entry.id);
      }
      throw error;
    }
  }

  private async propose(client: DevFactoryApi, kind: string, instruction: string, request: string, context: ReadContext, guide: string | undefined, signal: AbortSignal): Promise<void> {
    const { root, active, selection } = context;
    const earlier = this.conversation;
    const shown = earlier?.changes.filter((c) => this.inline.blocksLeft(c) !== undefined) ?? [];
    const earlierRoot = this.proposalRoot;
    const thread = this.busy?.thread ?? this.history.current.id;
    await this.inline.withdrawAll(); // a new round replaces what is shown in the files
    let proposal: Proposal;
    const looked: string[] = [];
    let conversation = earlier;
    try {
      const files = await this.context.reread(root, context.files);
      // Another chat or another repository: nothing to refine there.
      if (!conversation || !earlierRoot || !samePath(root, earlierRoot) || this.proposalThread !== thread) {
        conversation = new ProposalConversation(kind, files, selection, active);
      } else {
        conversation.kind = kind;
        conversation.follow(files, selection, active);
      }
      const asked = conversation.request(request, guide);
      const { reply, opened, tokens } = await askWithTools((use) => client.propose({ ...asked, ...use }, signal), this.tools(root, asked.files, (call) => {
        looked.push(describeCall(call));
        this.busyWith(looked.at(-1)!);
      }), signal);
      const unread = await this.overwritten(root, reply, [...asked.files, ...opened]);
      if (unread) {
        throw new Error(t("The model wanted to replace {0} without having read it whole, so nothing was changed. Add the file to the message and try again.", unread));
      }
      conversation.open(opened);
      proposal = reply;
      this.status = this.isDemo ? "" : t("{0} tokens.", tokens);
    } catch (error) {
      // Nothing came: what was waiting for a decision goes back to the files.
      for (const pending of shown) {
        await this.showQuietly(earlierRoot!, pending, false);
      }
      throw error;
    }
    await this.present(conversation, instruction, proposal, { root, thread, active, looked, mode: settings().proposalMode });
  }

  /** Lets the agent do a task in a copy of the project, and shows what it changed as a proposal. */
  private async work(client: DevFactoryApi, task: string, request: string, context: ReadContext, guide: string | undefined, signal: AbortSignal): Promise<void> {
    if (!this.connection.info?.features?.includes("agent")) {
      throw new Error(t("This server does not offer the agent mode: it is an old version, or it is switched off there."));
    }
    const { root, active } = context;
    const thread = this.busy?.thread ?? this.history.current.id;
    const earlier = this.proposalRoot && samePath(root, this.proposalRoot) && this.proposalThread === thread ? this.conversation : undefined;
    const undecided = earlier?.changes.filter((c) => c.status === "pending") ?? [];
    const shown = this.conversation?.changes.filter((c) => this.inline.blocksLeft(c) !== undefined) ?? [];
    const shownRoot = this.proposalRoot;
    await this.inline.withdrawAll(); // the files as they are, without what is only proposed
    let result: AgentResult;
    try {
      result = await this.agent.run(client, this.connection.info, {
        task: request, context, guide, signal, proposed: undecided.map((c) => ({ path: c.path, content: c.after })),
      });
    } catch (error) {
      for (const pending of shown) {
        await this.showQuietly(shownRoot!, pending, false);
      }
      throw error;
    }
    if (result.failure) {
      const cancelled = result.failure instanceof CancelledError;
      this.reply({ role: "assistant", kind: cancelled ? "note" : "error", text: describe(result.failure) });
      if (result.failure instanceof ApiError && result.failure.needsSignIn) {
        this.connection.signInExpired(describe(result.failure));
      }
    }
    if (!result.changes.length && !undecided.length) {
      for (const pending of shown) {
        await this.showQuietly(shownRoot!, pending, false); // of another chat: still to be decided
      }
      return;
    }
    const existing = new Set(result.files.map((f) => f.path));
    const conversation = new ProposalConversation("edit", result.files, undefined, active);
    const proposal: Proposal = {
      summary: result.summary, tokens: result.tokens,
      changes: result.changes.map(({ path: name, content }) => ({ path: name, action: content === undefined ? "delete" : existing.has(name) ? "modify" : "create", content: content ?? "", diff: "" })),
    };
    const { agentPermissions, proposalMode: asked } = settings();
    const mode = agentPermissions === "auto" && result.sound ? "auto" : asked === "diff" ? "diff" : "review";
    if (earlier) {
      this.conversation = undefined; // the new proposal already has what was left to decide
    }
    await this.present(conversation, task, proposal, { root, thread, active, looked: [], mode });
  }

  /** Makes a proposal the live one, and shows it: in the files, written at once or only listed. */
  private async present(conversation: ProposalConversation, instruction: string, proposal: Proposal, { root, thread, active, looked, mode }: { root: string; thread: string; active: string | undefined; looked: string[]; mode: ProposalMode }): Promise<void> {
    const earlier = this.conversation;
    if (conversation !== earlier) {
      const left = earlier?.changes.filter((c) => c.status === "pending").map((c) => c.path) ?? [];
      if (left.length) {
        this.reply({ role: "assistant", kind: "note", text: t("Withdrawn without deciding: {0} (from another chat or repository).", left.join(", ")) });
      }
      this.conversationNumber++;
      this.round = 0;
    }
    conversation.accept(instruction, proposal);
    this.conversation = conversation;
    this.proposalRoot = root;
    this.proposalThread = thread;
    this.round++;
    this.proposalEntry = this.reply({
      role: "assistant",
      kind: "proposal",
      summary: proposal.summary,
      conversation: this.conversationNumber,
      round: this.round,
      files: conversation.changes.map((c) => ({ path: c.path, action: c.action, ...c.counts() })),
      ...(looked.length && { looked }),
    }).id;
    const count = conversation.changes.length;
    if (count === 0) {
      this.status = t("No changes proposed.");
      return;
    }
    if (mode === "auto") {
      let applied = 0;
      let waiting = false;
      for (const pending of conversation.changes) {
        if (pending.sensitive && pending.action !== "delete") {
          // Never written without the developer: it waits in the file, block by block.
          waiting = (await this.showQuietly(root, pending, !waiting)) || waiting;
        } else if (pending.action !== "delete") {
          await this.apply(pending.id);
        }
        if (pending.status === "applied") {
          applied++;
        }
      }
      const left = conversation.changes.filter((c) => c.status === "pending").length;
      this.status = left
        ? t("Accepted automatically in {0} file(s); {1} left for you to decide (sensitive or deleted files, or ones you said no to).", applied, left)
        : t("Accepted automatically in {0} file(s). Ctrl+Z undoes it in each file.", applied);
      this.roundDecided();
      return;
    }
    let visible = 0;
    if (mode === "review") {
      // Go to the open file's change, else to one of this round; those still undecided from before come last.
      const now = new Set(proposal.changes.map((c) => c.path.toLowerCase()));
      const rank = (c: PendingChange) => (c.path === active ? 0 : now.has(c.path.toLowerCase()) ? 1 : 2);
      for (const pending of [...conversation.changes].sort((x, y) => rank(x) - rank(y))) {
        if (await this.showQuietly(root, pending, visible === 0)) {
          visible++;
        }
      }
      const first = conversation.changes.find((c) => c.status === "pending");
      if (!visible && first) {
        // Nothing can go in the files (deleted files, or sensitive ones with auto save): still show something.
        await this.guard(() => showDiff(root, first, this.proposals, true));
      }
    }
    this.status = visible
      ? t("The changes are in the file: green is added, red is removed, yellow is changed. Keep or discard each one there (Alt+Y / Alt+N), or everything here.")
      : t("{0} file(s) with changes. Check the diff and apply what you want; write another instruction to refine it.", count);
  }

  /** A file the model takes for new but is there, and it never saw whole: writing it would lose what it has. */
  private async overwritten(root: string, proposal: Proposal, seen: SourceFile[]): Promise<string | undefined> {
    for (const change of proposal.changes) {
      const known = change.action !== "create" || seen.some((f) => samePath(f.path, change.path));
      if (!known && (await readCurrent(vscode.Uri.file(toFull(root, change.path)))) !== undefined) {
        return change.path;
      }
    }
    return undefined;
  }

  /** Shows a change in its file without asking anything; if it cannot, the panel says why and the rest go on. */
  private async showQuietly(root: string, pending: PendingChange, reveal: boolean): Promise<boolean> {
    try {
      return await this.inline.show(root, pending, { ask: false, focus: false, reveal });
    } catch (error) {
      pending.note = t("Could not be shown in the file: {0}", describe(error));
      return false;
    }
  }

  private async reviewChanges(client: DevFactoryApi, request: string, signal: AbortSignal): Promise<void> {
    const start = this.context.startPath();
    if (!start) {
      throw new Error(t("Open a folder or a file of the repository so Patogramer knows what to review."));
    }
    const root = this.context.root ?? this.context.rootFor(start);
    if (!fs.existsSync(path.join(root, ".git"))) {
      throw new Error(t("{0} is not a Git repository.", root));
    }
    const diff = await gitDiff(root, MAX_CONTEXT_CHARS, signal);
    if (!diff.trim()) {
      throw new Error(t("There are no uncommitted changes in the repository."));
    }
    const review = await client.review({ diff, request, files: [] }, signal);
    this.reply({ role: "assistant", kind: "review", source: t("Your uncommitted changes"), summary: review.summary, findings: review.findings, root });
  }

  async reviewProposal(): Promise<void> {
    const conversation = this.conversation;
    const diff = conversation?.changes.filter((c) => c.status === "pending").map((c) => c.unifiedDiff()).join("") ?? "";
    const root = this.proposalRoot;
    if (!diff.trim() || !root) {
      this.error = t("There are no pending changes to review.");
      this.notify();
      return;
    }
    this.history.add({ role: "user", mode: "review", text: t("Review the proposal"), files: [] });
    await this.withBusy(t("Reviewing the proposal…"), async (signal) => {
      const client = await this.ensureConnected();
      const review = await client.review({ diff, request: "Review this proposed change before it is applied.", files: [] }, signal);
      this.reply({ role: "assistant", kind: "review", source: t("The proposal, before applying it"), summary: review.summary, findings: review.findings, root });
    });
  }

  // --- Proposal actions ------------------------------------------------------------------------
  private change(id: string): PendingChange | undefined {
    return this.conversation?.changes.find((c) => c.id === id);
  }

  /** Every block of a file was decided in the editor. */
  private settled({ pending, content, accepted, original }: Settled): void {
    const conversation = this.conversation;
    if (!conversation || !conversation.changes.includes(pending)) {
      return;
    }
    if (accepted && this.proposalRoot) {
      this.snapshots.remember(this.proposalEntry, this.proposalRoot, pending.path, original);
    }
    if (pending.action === "create" && !accepted) {
      conversation.discard(pending);
    } else {
      conversation.settle(pending, content, accepted);
    }
    this.status = accepted
      ? t("{0}: what you accepted stays in the file (Ctrl+Z undoes it).", pending.path)
      : t("{0} is as it was.", pending.path);
    this.roundDecided();
    this.notify();
    void this.flushCheck();
  }

  /** Every change of the round is decided: maybe run the check. */
  private roundDecided(): void {
    const changes = this.conversation?.changes ?? [];
    if (settings().checkAfterApply && changes.length && changes.every((c) => c.status !== "pending") && changes.some((c) => c.status === "applied")) {
      this.checkSoon = true;
    }
  }

  private async flushCheck(): Promise<void> {
    if (this.checkSoon && !this.busy) {
      this.checkSoon = false;
      await this.check.run(this.proposalThread);
    }
  }

  checkCommand(): string | undefined {
    return this.check.command();
  }

  runCheck(): Promise<void> {
    return this.check.run();
  }

  /** Asks for a fix of what makes the check fail, with its output. */
  async fixCheck(entryId: string): Promise<void> {
    const entry = this.history.find(entryId);
    if (entry?.role !== "assistant" || entry.kind !== "check") {
      return;
    }
    this.setMode("fix");
    await this.run(t("Fix what makes {0} fail.", entry.command), { extra: checkFailedText(entry), label: t("output of {0}", entry.command) });
  }

  /** Puts back every file a round changed, as it was before the round. */
  async undoRound(entryId: string, ask = true): Promise<void> {
    const entry = this.history.find(entryId);
    if (entry?.role !== "assistant" || entry.kind !== "proposal" || !this.snapshots.has(entryId)) {
      return;
    }
    await this.guard(async () => {
      if (this.proposalEntry === entryId) {
        await this.inline.withdrawAll();
      }
      const count = await this.snapshots.undo(entryId, ask);
      if (count === undefined) {
        return;
      }
      if (this.proposalEntry === entryId) {
        this.conversation = undefined;
        this.round = 0;
        this.proposalEntry = undefined;
      }
      this.history.add({ role: "assistant", kind: "note", text: t("Round undone: {0} file(s) as they were (Ctrl+Z redoes it in each file).", count) });
    });
  }

  async showDiff(id: string): Promise<void> {
    const pending = this.change(id);
    const root = this.proposalRoot;
    if (pending && root) {
      await this.guard(() => showDiff(root, pending, this.proposals));
    }
  }

  /** Shows a change inside its file (or goes to it if it is already shown). */
  async showInFile(id: string): Promise<void> {
    const pending = this.change(id);
    const root = this.proposalRoot;
    if (pending && pending.status === "pending" && root) {
      await this.guard(() => this.inline.show(root, pending, { ask: true, focus: true, reveal: true }));
    }
  }

  async apply(id: string): Promise<void> {
    const pending = this.change(id);
    const root = this.proposalRoot;
    if (!pending || pending.status !== "pending" || !root || !this.conversation) {
      return;
    }
    if (this.inline.blocksLeft(pending) !== undefined) {
      await this.guard(() => this.inline.decideChange(pending, true));
      return;
    }
    try {
      const save = settings().saveAfterApply;
      const before = await readCurrent(vscode.Uri.file(path.join(root, pending.path)));
      if (await applyChange(root, pending, save)) {
        this.snapshots.remember(this.proposalEntry, root, pending.path, before);
        this.conversation.markApplied(pending);
        this.status = save ? t("Applied and saved: {0}.", pending.path) : t("Applied: {0}. Save with Ctrl+S (Ctrl+Z undoes it).", pending.path);
      }
    } catch (error) {
      pending.status = "failed";
      pending.error = describe(error);
      this.error = pending.error;
    }
    this.roundDecided();
    this.notify();
    void this.flushCheck();
  }

  async applyAll(): Promise<void> {
    for (const pending of this.conversation?.changes.filter((c) => c.status === "pending") ?? []) {
      // Shown in its file or not, a sensitive one is never kept in bulk without a yes (applyChange asks for the rest).
      if (pending.sensitive && this.inline.blocksLeft(pending) !== undefined && !(await confirmSensitive(pending))) {
        break;
      }
      await this.apply(pending.id);
      if (pending.status === "pending") {
        break; // the developer said no: stop asking
      }
    }
  }

  async discard(id: string): Promise<void> {
    const pending = this.change(id);
    if (!pending || pending.status !== "pending" || !this.conversation) {
      return;
    }
    if (this.inline.blocksLeft(pending) !== undefined) {
      await this.guard(() => this.inline.decideChange(pending, false));
      return;
    }
    this.conversation.discard(pending);
    this.roundDecided();
    this.notify();
    void this.flushCheck();
  }

  async discardAll(): Promise<void> {
    for (const pending of this.conversation?.changes.filter((c) => c.status === "pending") ?? []) {
      await this.discard(pending.id);
    }
    this.notify();
  }

  // --- Conversations (see Conversations) ---------------------------------------------------------------
  newConversation(): Promise<void> {
    return this.conversations.newConversation();
  }

  /** Takes the live proposal out of the files; with `thread`, only if it belongs to that chat. */
  private async dropLiveConversation(thread?: string): Promise<void> {
    if (thread !== undefined && this.conversation && this.proposalThread !== thread) {
      return;
    }
    await this.inline.withdrawAll();
    this.conversation = undefined;
    this.proposalRoot = undefined;
    this.proposalThread = undefined;
    this.round = 0;
    this.proposalEntry = undefined;
    this.jobs.list = undefined;
    this.error = "";
    this.status = "";
  }

  /** Deletes the open chat, or the one given. */
  deleteConversation(id?: string): Promise<void> {
    return this.conversations.remove(id);
  }

  async clearHistory(): Promise<void> {
    if (await this.conversations.clear()) {
      this.snapshots.clear();
    }
  }

  pickConversation(): Promise<void> {
    return this.conversations.pick();
  }

  searchHistory(): Promise<void> {
    return this.conversations.search();
  }

  exportConversation(): Promise<void> {
    return this.conversations.export();
  }

  // --- Project guide (see ProjectGuide) ----------------------------------------------------------------
  /** Reads the whole repository, after saying what it takes (`ask`), so every later answer knows the project. */
  async learnProject(ask = true): Promise<void> {
    try {
      await this.guide.learn(ask);
    } catch (error) {
      if (error instanceof ApiError && error.needsSignIn && this.connection.view().signIn) {
        this.connection.signInExpired(describe(error));
      } else {
        void vscode.window.showErrorMessage(`Patogramer: ${describe(error)}`);
      }
      this.notify();
    }
  }

  // --- Git (see GitWriter) ---------------------------------------------------------------------------
  commitMessage(): Promise<void> {
    return this.git.commitMessage();
  }

  prDescription(): Promise<void> {
    return this.git.prDescription();
  }

  // --- From the editor ---------------------------------------------------------------------------
  /** Sends a message about some lines of a file: the lightbulb and the chat in the editor use it. */
  async runOn(editor: vscode.TextEditor, range: vscode.Range, mode: ModeId, text: string): Promise<void> {
    const document = editor.document;
    const end = document.lineAt(Math.min(document.lineCount - 1, range.end.line)).range.end;
    editor.selection = new vscode.Selection(new vscode.Position(range.start.line, 0), end);
    this.context.lastEditor = editor;
    this.context.includeActive = true;
    this.setMode(mode);
    await this.run(text);
  }

  /** The lightbulb: selects the error's lines and asks for a fix (or an explanation). */
  async fixDiagnostic(request: DiagnosticRequest): Promise<void> {
    const document = await vscode.workspace.openTextDocument(request.uri);
    const editor = await vscode.window.showTextDocument(document);
    await this.runOn(editor, request.range, request.explain ? "ask" : "fix", diagnosticMessage(request));
  }

  async openFinding(entryId: string, index: number): Promise<void> {
    const entry = this.history.find(entryId);
    if (entry?.role === "assistant" && entry.kind === "review" && entry.findings[index]) {
      const finding = entry.findings[index];
      await this.guard(() => openAtLine(entry.root, finding.path, finding.line));
    }
  }

  /** How many blocks of the live proposal are still shown in files. */
  blocksLeft(): number {
    return (this.conversation?.changes ?? []).reduce((sum, c) => sum + (this.inline.blocksLeft(c) ?? 0), 0);
  }

  // --- Panel plumbing ------------------------------------------------------------------------
  private async guard(action: () => Promise<unknown>): Promise<void> {
    try {
      this.error = "";
      await action();
    } catch (error) {
      this.error = describe(error);
    }
    this.notify();
  }

  async handle(message: Message): Promise<void> {
    const id = String(message.id ?? "");
    switch (message.type) {
      case "ready":
        this.notify();
        if (!this.connection.client && !this.connection.error) {
          void this.connection.connect(true);
        }
        break;
      case "connect":
        await this.connect();
        break;
      case "settings":
        await vscode.commands.executeCommand("workbench.action.openSettings", "devfactory");
        break;
      case "demo":
        await this.setDemo(Boolean(message.value));
        break;
      case "proposalMode":
        await this.setProposalMode(String(message.value));
        break;
      case "agentPermissions":
        await this.setAgentPermissions(String(message.value));
        break;
      case "answer":
        if (this.asking?.id === id) {
          this.asking.resolve({ value: String(message.value ?? ""), text: String(message.text ?? "").trim().slice(0, 4000) });
        }
        break;
      case "signIn":
        await this.signIn();
        break;
      case "setApiToken":
        await this.setApiToken();
        break;
      case "signOut":
        await this.signOut();
        break;
      case "mode":
        this.setMode(String(message.mode) as ModeId);
        break;
      case "send":
        await this.run(String(message.text ?? ""));
        break;
      case "retry":
        await this.retry();
        break;
      case "doIt":
        await this.doIt(id);
        break;
      case "starter":
        await this.starter(String(message.action));
        break;
      case "cancel":
        this.cancel();
        break;
      case "pickFiles":
        await this.pickFiles();
        break;
      case "addOpenFiles":
        await this.addOpenFiles();
        break;
      case "removeFile":
        this.context.removeFile(String(message.path));
        break;
      case "includeActive":
        this.context.includeActive = Boolean(message.value);
        this.notify();
        break;
      case "mention": {
        const items = await this.context.suggest(String(message.query ?? "")).catch(() => []);
        this.posted.fire({ type: "mentions", seq: message.seq, items: items.map(({ kind, label, detail, full, line }) => ({ kind, label, detail, full, line })) });
        break;
      }
      case "addMention":
        await this.addFiles([vscode.Uri.file(String(message.full))]);
        break;
      case "dropFiles": {
        const uris = (Array.isArray(message.uris) ? message.uris : [])
          .map((value) => String(value).trim())
          .filter(Boolean)
          .map((value) => (/^[a-z][\w+.-]+:/i.test(value) && !/^[a-z]:[\\/]/i.test(value) ? vscode.Uri.parse(value, true) : vscode.Uri.file(value)));
        await this.addFiles(uris);
        break;
      }
      case "openLink":
        await this.openLink(id, String(message.text));
        break;
      case "openFile": {
        const root = this.context.root;
        if (root) {
          await this.guard(() => openAtLine(root, String(message.path), 1));
        }
        break;
      }
      case "diff":
        await this.showDiff(id);
        break;
      case "showInFile":
        await this.showInFile(id);
        break;
      case "apply":
        await this.apply(id);
        break;
      case "discard":
        await this.discard(id);
        break;
      case "applyAll":
        await this.applyAll();
        break;
      case "discardAll":
        await this.discardAll();
        break;
      case "reviewProposal":
        await this.reviewProposal();
        break;
      case "newConversation":
        await this.newConversation();
        break;
      case "deleteConversation":
        await this.deleteConversation();
        break;
      case "clearHistory":
        await this.clearHistory();
        break;
      case "finding":
        await this.openFinding(id, Number(message.index));
        break;
      case "cancelJob":
        await this.guard(() => this.jobs.cancel());
        break;
      case "downloadJob":
        await this.jobs.download();
        break;
      case "listJobs":
        await this.jobs.listMine();
        break;
      case "followJob":
        this.jobs.list = undefined;
        if (!this.history.all.some((e) => e.role === "assistant" && e.kind === "job" && e.job === id)) {
          this.history.add({ role: "assistant", kind: "job", job: id, prompt: String(message.prompt ?? "") });
        }
        void this.jobs.watch(id);
        break;
      case "runCheck":
        await this.runCheck();
        break;
      case "fixCheck":
        await this.fixCheck(id);
        break;
      case "undoRound":
        await this.undoRound(id);
        break;
      case "conversations":
        await this.pickConversation();
        break;
      case "searchHistory":
        await this.searchHistory();
        break;
      case "exportConversation":
        await this.exportConversation();
        break;
      case "includeTerminal":
        this.context.includeTerminal = Boolean(message.value);
        this.notify();
        break;
      case "learnProject":
        await this.learnProject();
        break;
      case "explore":
        this.explore = Boolean(message.value);
        this.notify();
        break;
      case "includeGuide":
        this.guide.include = Boolean(message.value);
        this.notify();
        break;
      case "includeRelated":
        this.context.includeRelated = Boolean(message.value);
        this.notify();
        break;
      case "commitMessage":
        await this.commitMessage();
        break;
      case "prDescription":
        await this.prDescription();
        break;
      case "copy": {
        const entry = this.history.find(id);
        if (entry?.role === "assistant" && (entry.kind === "answer" || entry.kind === "agent")) {
          await vscode.env.clipboard.writeText(entry.text);
          this.status = t("Answer copied.");
          this.notify();
        }
        break;
      }
    }
  }

  /** Redraws the panel (also after the language changes). */
  notify(): void {
    this.updateStatusItem();
    this.changed.fire();
  }

  private updateStatusItem(): void {
    const { text, tooltip } = this.connection.describeStatus(this.asking ? t("It needs your answer") : this.busy?.label);
    this.statusItem.text = text;
    this.statusItem.tooltip = tooltip;
    this.statusItem.show();
  }

  /** What the webview draws. Only data: no tokens. */
  state(): unknown {
    const conversation = this.conversation;
    const failed = this.failedMessage() !== undefined && this.history.all.at(-1)?.id;
    return {
      language: getLanguage(),
      modes: MODES.map(({ id, optional }) => ({ id, label: modeText(id).label, placeholder: modeText(id).placeholder, optional: Boolean(optional) })),
      mode: this.mode,
      proposalMode: settings().proposalMode,
      agentPermissions: settings().agentPermissions,
      prompt: this.asking && { id: this.asking.id, ...this.asking.prompt },
      connection: this.connection.view(),
      busy: this.busy?.label ?? "",
      status: this.status,
      error: this.error,
      ...this.context.view(),
      thread: { title: this.history.current.title, count: this.history.list.length },
      focus: this.conversations.takeFocus(),
      check: this.checkCommand() ?? "",
      guide: this.guide.view(),
      explore: { available: this.connection.streams && Boolean(this.connection.info?.features?.includes("tools")), on: this.explore },
      history: this.history.all.map((entry) => {
        if (entry.role === "assistant" && entry.kind === "proposal") {
          const live = Boolean(conversation) && entry.conversation === this.conversationNumber && entry.round === this.round;
          return { ...entry, live, undo: this.snapshots.has(entry.id), links: this.linksOf(entry) };
        }
        if (entry.role === "assistant" && entry.kind === "job") {
          return { ...entry, live: this.jobs.current?.id === entry.job };
        }
        if (entry.role === "assistant" && entry.kind === "answer") {
          return entry.streaming ? entry : { ...entry, doable: this.questionOf(entry.id) !== undefined, links: this.linksOf(entry) };
        }
        if (entry.role === "assistant" && entry.kind === "agent") {
          return entry.streaming ? entry : { ...entry, links: this.linksOf(entry) };
        }
        if (entry.role === "user" ? entry.files.length : entry.kind === "review") {
          return { ...entry, links: this.linksOf(entry) };
        }
        return entry.id === failed ? { ...entry, retry: true } : entry;
      }),
      proposal: conversation && {
        changes: conversation.changes.map((c) => ({
          id: c.id, path: c.path, action: c.action, status: c.status, sensitive: c.sensitive, error: c.error ?? "", note: c.note ?? "",
          blocks: this.inline.blocksLeft(c) ?? null, ...c.counts(),
        })),
      },
      job: this.jobs.current,
      jobs: this.jobs.list,
    };
  }
}

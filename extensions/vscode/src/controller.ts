import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { Agent } from "./agent";
import { Assistant } from "./assistant";
import { ChatLinks } from "./chatLinks";
import { DiagnosticRequest, diagnosticMessage } from "./codeActions";
import { ContextFiles } from "./contextFiles";
import { Connection } from "./connection";
import { Conversations } from "./conversations";
import { againText, MAX_TEXT, answerText, checkFailedText, conversationText, failedCommandText, findingsText, fitExtras, openFileText, withContext } from "./core/context";
import { conflictText, conflictedFiles, conflictsIn } from "./core/conflicts";
import { duration } from "./core/duration";
import { LEVELS, isLevel, levelOf } from "./core/effort";
import { FirstSteps, FirstStepsRecord } from "./core/firstSteps";
import { ChatHistory, Entry, Thread, WaitingTask } from "./core/history";
import { getLanguage, t } from "./core/i18n";
import { lineHistory } from "./core/lineHistory";
import { notesFile, readProjectNotes } from "./core/notes";
import { FileStore, SavedRun } from "./core/savedRuns";
import { ratedKind } from "./core/ratings";
import { newVersion } from "./core/releases";
import { ApiError, DevFactoryApi } from "./core/serverClient";
import { SuggestionDays, Suggestions } from "./core/suggestions";
import { systemNotice } from "./core/systemNotice";
import { mayHoldSecrets, samePath, toFull, toRelative } from "./core/workspace";
import { openAtLine, readCurrent } from "./editorOps";
import { CorrectionWatch } from "./correctionWatch";
import { GitWriter } from "./gitWriter";
import { HalfWay } from "./halfWay";
import { AGENT_MODES, Host, MODES, ModeId, QUICK_MODES, Task, autonomy, describe, explainText, modeText, proposalMode, settings } from "./host";
import { Pages } from "./pages";
import { PanelMessage, handleMessage } from "./panelMessages";
import { ProjectCheck } from "./projectCheck";
import { ProjectGuide } from "./projectGuide";
import { Proposals } from "./proposals";
import { TaskQueue } from "./taskQueue";
import { Tasks } from "./tasks";
import { TypingHelp } from "./typingHelp";

export { MODES, describe } from "./host";
export type { ModeId, ProposalMode } from "./host";

const HISTORY_KEY = "devfactory.history";
/** Drawing the panel for each word that arrives would be too much. */
const SOON_MS = 60;
/** The developer knows what the agent does when it does not ask. */
const UNATTENDED_KEY = "devfactory.unattendedAgreed";
/** The new version that the developer does not want to hear about again. */
const DISMISSED_KEY = "devfactory.dismissedVersion";

/** How many suggestions while typing were accepted, by day. */
const SUGGESTIONS_KEY = "devfactory.suggestionCounts";
/** How far the developer is in the first steps. */
const FIRST_STEPS_KEY = "devfactory.firstSteps";

/** Of what is known from Git about a conflict or some lines, the most characters that go with the message. */
const MAX_FROM_GIT = 13_000;

/** What the panel can change with `setSetting`, and what it is. */
const PANEL_SETTINGS: Record<string, string> = { agentReview: "boolean", agentTestFirst: "boolean", agentHelpers: "boolean", agentMixModels: "boolean", agentModel: "string", agentMaxTokens: "number", completions: "boolean", completionsContext: "boolean", nextEdits: "boolean", model: "string" };

/** Extra context for one message, and how the chat names it. */
interface Attachment {
  extra: string;
  label: string;
  /** The message is about these files, instead of the open one and those added. */
  about?: { root: string; files: string[] };
}

/** Everything the panel shows, and every action it offers. The parts live in their own modules. */
export class Controller implements Host, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  /** Messages for the panel other than its state (the @mention suggestions). */
  private readonly posted = new vscode.EventEmitter<PanelMessage>();
  readonly onDidPost = this.posted.event;
  readonly history: ChatHistory;
  readonly context: ContextFiles;
  readonly connection: Connection;
  readonly tasks: Tasks;
  readonly queue: TaskQueue;
  readonly proposals: Proposals;
  readonly conversations: Conversations;
  readonly guide: ProjectGuide;
  readonly git: GitWriter;
  private readonly halfWay: HalfWay;
  readonly pages: Pages;
  readonly typing: TypingHelp;
  private readonly corrections: CorrectionWatch;
  private readonly assistant: Assistant;
  private readonly agent: Agent;
  private readonly check: ProjectCheck;
  private readonly links: ChatLinks;
  /** The messages sent since VS Code opened, as they were written, to send them again. */
  private readonly sent = new Map<string, { mode: ModeId; text: string; attach?: Attachment; again?: string }>();
  private readonly statusItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private redraw: NodeJS.Timeout | undefined;

  /** The mode of each tab. */
  private chatMode: ModeId = "ask";
  private agentMode: ModeId = "agent";
  /** The model may look at the project by itself. */
  private explore = vscode.workspace.getConfiguration("devfactory").get<boolean>("exploreProject", true);
  /** Whether the panel is on screen, to say elsewhere that it needs an answer. */
  isPanelVisible: () => boolean = () => true;
  /** The chats whose changes are all decided: their check runs as soon as nothing else does there. */
  private readonly checkSoon = new Set<string>();
  private readonly firstSteps: FirstSteps;

  constructor(private readonly extension: vscode.ExtensionContext) {
    const storage = (extension.storageUri ?? extension.globalStorageUri).fsPath;
    this.history = new ChatHistory(extension.workspaceState.get(HISTORY_KEY), (data) => void extension.workspaceState.update(HISTORY_KEY, data));
    this.firstSteps = new FirstSteps(
      () => extension.globalState.get<FirstStepsRecord>(FIRST_STEPS_KEY),
      (record) => void extension.globalState.update(FIRST_STEPS_KEY, record),
      this.history.all.length > 0 || this.history.list.length > 1,
    );
    this.tasks = new Tasks({
      history: () => this.history,
      notify: () => this.notify(),
      isPanelVisible: () => this.isPanelVisible(),
      signInExpired: (message) => this.connection.signInExpired(message),
      openThread: (id) => this.conversations.open(id),
      ended: () => void this.queue.next(),
      spent: (tokens) => this.connection.spent(tokens),
      away: (text) => this.away(text),
    });
    this.queue = new TaskQueue(() => this.history, this.tasks, (thread, waiting) => this.startTask(thread, waiting));
    this.context = new ContextFiles(this, () => void this.commandFailed());
    this.links = new ChatLinks(this.history, this.context);
    this.connection = new Connection(this, extension.secrets, () => this.pages?.reset(), (signal, waiting) => this.tasks.waiting(signal, waiting));
    this.proposals = new Proposals({
      history: this.history,
      say: (status, thread) => this.tasks.say(status, thread),
      fail: (error, thread) => this.tasks.fail(error, thread),
      notify: () => this.notify(),
      guard: (action) => this.guard(action),
      kept: (entry, root, file, before, after) => this.corrections.kept(entry, root, file, before, after),
      decided: (thread) => this.decided(thread),
    }, path.join(storage, "rounds"));
    this.conversations = new Conversations(this, (thread) => this.proposals.drop(thread), () => this.chatOpened(), this.tasks);
    this.check = new ProjectCheck(this, this.context, (thread) => {
      const live = this.proposals.of(thread);
      return live && { root: live.root, changes: live.conversation.changes };
    });
    this.guide = new ProjectGuide(this, this.context, this.connection, extension.globalState);
    this.agent = new Agent(this, extension.workspaceState, new FileStore<SavedRun>(path.join(storage, "runs")), new FileStore<SavedRun>(path.join(storage, "finished-runs")));
    this.assistant = new Assistant(this, this.connection, this.context, this.proposals, this.agent, () => this.explores);
    this.git = new GitWriter(this, this.context);
    this.halfWay = new HalfWay(() => this.context.anyRoot, () => !this.history.all.length && !this.history.current.agent && this.isPanelVisible(), () => this.notify());
    this.pages = new Pages(this, this.connection, this.context);
    this.corrections = new CorrectionWatch(extension.workspaceState, () => this.notify());
    this.typing = new TypingHelp(
      this.connection,
      new Suggestions(() => extension.globalState.get<SuggestionDays>(SUGGESTIONS_KEY), (days) => void extension.globalState.update(SUGGESTIONS_KEY, days)),
      (full) => this.context.rootFor(full), (document) => this.proposals.inline.shows(document.uri), () => this.notify(),
    );
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    this.statusItem.command = "devfactory.openPanel";
    this.disposables.push(
      this.connection,
      this.changed,
      this.posted,
      this.context,
      this.proposals,
      this.corrections,
      this.typing,
      this.statusItem,
      vscode.workspace.onDidSaveTextDocument(() => this.halfWay.look(true)),
      vscode.window.onDidChangeWindowState((now) => now.focused && this.halfWay.look(true)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("devfactory.serverUrl") || event.affectsConfiguration("devfactory.demoMode")) {
          this.connection.disconnect();
          void this.connection.connect(true);
        }
      }),
    );
    this.updateStatusItem();
  }

  dispose(): void {
    clearTimeout(this.redraw);
    this.tasks.cancelAll();
    this.disposables.forEach((d) => d.dispose());
  }

  // --- Host ----------------------------------------------------------------------------------------
  get isDemo(): boolean {
    return this.connection.demo;
  }

  get isBusy(): boolean {
    return this.tasks.isBusy();
  }

  withBusy(label: string, action: (signal: AbortSignal, task: Task) => Promise<void>, thread?: string): Promise<void> {
    return this.tasks.run(label, action, thread);
  }

  say(status: string): void {
    this.tasks.say(status);
  }

  fail(error: string): void {
    this.tasks.fail(error);
  }

  /** A notice of the system, if VS Code is not the window in use. In a remote one this runs in another computer. */
  private away(text: string): void {
    if (settings().systemNotices && !vscode.window.state.focused && !vscode.env.remoteName) {
      void systemNotice("Patogramer", text);
    }
  }

  /** Runs an action of the panel: what goes wrong is said under the message box. */
  async guard(action: () => Promise<unknown>): Promise<void> {
    this.tasks.fail("");
    try {
      await action();
    } catch (error) {
      this.tasks.fail(describe(error));
    }
    this.notify();
  }

  post(message: PanelMessage): void {
    this.posted.fire(message);
  }

  // --- Connection (see Connection) ----------------------------------------------------------------
  connect(quiet = false): Promise<boolean> {
    return this.connection.connect(quiet);
  }

  ensureConnected(): Promise<DevFactoryApi> {
    return this.connection.ensureConnected();
  }

  /** The developer decides every block in the file ("review"), they are accepted at once ("auto"), or only the diff. */
  async setProposalMode(mode: string): Promise<void> {
    await vscode.workspace.getConfiguration("devfactory").update("proposalMode", proposalMode(mode), vscode.ConfigurationTarget.Global);
    this.tasks.say(proposalMode(mode) === "auto"
      ? t("The changes are written at once (Ctrl+Z undoes them). Sensitive files wait for you.")
      : proposalMode(mode) === "review" ? t("You decide on every change, in the file.") : t("Changes will only be shown as a diff."));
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
    this.tasks.say(autonomy(value) === "auto"
      ? t("Without asking: the agent works on its own and writes the result if the check passes. Sensitive files wait for you.")
      : t("Asking: the agent needs your yes for each change and command, and you decide on the result."));
    this.notify();
  }

  /** Whether the agent shows its plan and waits before changing anything. */
  async setAgentPlan(on: boolean): Promise<void> {
    await vscode.workspace.getConfiguration("devfactory").update("agentPlan", on, vscode.ConfigurationTarget.Global);
    this.tasks.say(on ? t("The agent shows you its plan before it changes anything.") : t("The agent starts without showing you its plan."));
    this.notify();
  }

  /** The other settings that the panel can change. */
  async setSetting(name: string, value: unknown): Promise<void> {
    const kind = PANEL_SETTINGS[name];
    if (kind && typeof value === kind) {
      await vscode.workspace.getConfiguration("devfactory").update(name, value, vscode.ConfigurationTarget.Global);
      void this.queue.next();
      this.notify();
    }
  }

  /** How much the agent puts into its tasks: a value for each of its settings. */
  async setAgentLevel(level: string): Promise<void> {
    if (!isLevel(level)) {
      return;
    }
    const config = vscode.workspace.getConfiguration("devfactory");
    for (const [name, value] of Object.entries(LEVELS[level])) {
      await config.update(name, value, vscode.ConfigurationTarget.Global);
    }
    this.notify();
  }

  /** Says whether an answer was good, or takes it back. Only the kind of work goes to the server. */
  async rate(id: string, good: boolean): Promise<void> {
    const kind = ratedKind(this.history.all, id);
    const entry = this.history.find(id);
    if (!kind || !entry) {
      return;
    }
    const before = (entry as { rating?: boolean }).rating;
    const now = before === good ? undefined : good;
    const mark = (rating: boolean | undefined) => {
      this.history.update(id, { rating } as Partial<Entry>);
      if (entry.role === "assistant" && entry.kind === "proposal") {
        this.proposals.of(this.history.threadOf(id)?.id ?? "")?.conversation.judge(entry.summary, rating !== false);
      }
    };
    mark(now);
    await this.guard(async () => {
      try {
        await (await this.ensureConnected()).rate({ kind, good: now ?? null, before: before ?? null });
      } catch (error) {
        mark(before);
        throw error;
      }
    });
  }

  /** The version to tell the developer about, if there is a newer one. */
  private newVersion() {
    return newVersion(this.connection.who?.extensions, String(this.extension.extension.packageJSON.version), this.extension.globalState.get<string>(DISMISSED_KEY), getLanguage());
  }

  async downloadUpdate(): Promise<void> {
    const url = this.newVersion()?.url;
    if (url) {
      await vscode.env.openExternal(vscode.Uri.parse(url, true));
    }
  }

  async dismissUpdate(): Promise<void> {
    await this.extension.globalState.update(DISMISSED_KEY, this.newVersion()?.version);
    this.notify();
  }

  /** No suggestions while typing for an hour, or again now. */
  pauseSuggestions(on: boolean): void {
    this.typing.pause(on);
    this.notify();
  }

  /** Whether to suggest code while typing in a language. */
  async suggestIn(language: string, on: boolean): Promise<void> {
    if (language) {
      await this.typing.useLanguage(language, on);
      this.notify();
    }
  }

  /** The developer wants what they always correct to be a rule of the project, or does not want to hear about it. */
  async answerLesson(yes: boolean): Promise<void> {
    if (await this.corrections.answer(yes, this.context.anyRoot)) {
      this.tasks.say(t("Written in the notes of the project: they go with every message."));
    }
    this.notify();
  }

  async forgetPermissions(): Promise<void> {
    await this.agent.forgetPermissions();
    void vscode.window.showInformationMessage(t("Patogramer will ask again for everything in this project."));
  }

  /** Opens what the agent wrote down about the project, to read or change it. */
  async openNotes(): Promise<void> {
    await this.guard(async () => {
      const root = this.context.anyRoot;
      if (!root) {
        throw new Error(t("Open a folder or a file of the repository first."));
      }
      await vscode.window.showTextDocument(vscode.Uri.file(notesFile(root)));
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

  setExplore(on: boolean): void {
    this.explore = on;
    this.notify();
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
  get mode(): ModeId {
    const { agent, entries } = this.history.current;
    return !agent ? this.chatMode : entries.length ? "agent" : this.agentMode; // a task goes on with the agent
  }

  /** Chooses the mode of the next message, in its tab. */
  async setMode(mode: ModeId): Promise<void> {
    if (!MODES.some((m) => m.id === mode)) {
      return;
    }
    if (AGENT_MODES.includes(mode)) {
      this.agentMode = mode;
    } else {
      this.chatMode = mode;
    }
    if (!this.isInTabOf(mode)) {
      await this.showTab(AGENT_MODES.includes(mode) ? "agent" : "chat");
    }
    this.notify();
  }

  private isInTabOf(mode: ModeId): boolean {
    return AGENT_MODES.includes(mode) === Boolean(this.history.current.agent);
  }

  /** The Agent tab opens at its list of tasks, and the Chat tab at the chat that was open. */
  async showTab(tab: string): Promise<void> {
    if (tab === "agent") {
      this.history.newThread(new Date(), true);
    } else {
      this.history.switchToChat();
    }
    await this.pages.show("");
    await this.chatOpened();
  }

  cancel(): void {
    this.tasks.cancel();
  }

  /**
   * Sends a message in the mode of the tab or in another, or the command of the team it names ("/name ...").
   * `again` is what was wrong with its earlier answer.
   */
  async run(text: string, attach?: Attachment, wanted = this.mode, again?: string): Promise<void> {
    if (!this.tasks.canStart()) {
      return;
    }
    const typed = text.trim();
    let command: { mode: string; text: string } | undefined;
    if (typed.startsWith("/") && !attach) {
      command = await this.pages.command(typed);
      if (!this.tasks.canStart()) {
        return; // something else started meanwhile
      }
    }
    const mode = MODES.find((m) => m.id === (command?.mode ?? wanted))!;
    const input = command?.text ?? typed;
    if (!input && !mode.optional) {
      this.tasks.fail(mode.id === "ask" ? t("Write the question.") : t("Describe what you want."));
      this.notify();
      return;
    }
    if (!this.isInTabOf(mode.id)) {
      await this.showTab(AGENT_MODES.includes(mode.id) ? "agent" : "chat");
    }
    if (!this.canSend()) {
      return;
    }
    if (QUICK_MODES.includes(mode.id)) {
      this.chatMode = "edit"; // what is written next refines it
    }
    const label = [...(attach ? [attach.label] : []), ...(again ? [t("what was wrong with the earlier answer")] : [])];
    const files = mode.id === "review" ? [] : attach?.about?.files ?? this.context.names();
    const earlier = [...this.history.all];
    const message = this.history.add({ role: "user", mode: mode.id, text: typed || modeText(mode.id).label, files: [...files, ...label] });
    const thread = this.history.current.id;
    this.links.forget();
    this.sent.set(message.id, { mode: wanted, text: typed, attach, again });
    let waiting: WaitingTask | undefined;
    await this.withBusy(mode.id === "agent" ? t("Preparing the task…") : modeText(mode.id).working, async (_, task) => {
      const client = await this.ensureConnected();
      if (mode.id === "review") {
        await this.assistant.reviewChanges(client, task, withContext(input, [again ?? ""]));
        return;
      }
      const asks = mode.id === "ask"; // a question may be about anything: it needs no file, nor a project
      const noneIsFine = asks || (this.explores || mode.id === "agent" || this.context.namesSomething(input)) && Boolean(input);
      const context = await this.context.read(true, this.connection.demo, noneIsFine, attach?.about, asks);
      const sentNames = context.files.map((f) => f.path);
      this.history.update(message.id, { root: context.root || undefined, files: [...sentNames, ...label] });
      const named = await this.context.named(input, context.root, task.signal);
      const extras = fitExtras([again ?? "", openFileText(context.active), ...(attach ? [attach.extra] : []), ...named, ...this.context.extras(context.problems)], MAX_TEXT - input.length);
      if (!attach) {
        // One that brings its own (the answer to apply, the output to fix) is about that and nothing else.
        extras.push(conversationText(earlier, MAX_TEXT - withContext(input, extras).length, mode.id !== "ask"));
      }
      const full = withContext(input, extras);
      if (mode.id === "agent") {
        waiting = { since: Date.now(), text: input, full, root: context.root, files: sentNames, selection: context.selection, active: context.active };
        return;
      }
      const request = { text: input, full, context, guide: this.guideFor(context.root, input, sentNames) };
      if (mode.id === "ask") {
        await this.assistant.answer(client, task, request);
      } else {
        await this.assistant.propose(client, task, mode.kind!, request);
      }
      this.firstSteps.mark({ asked: true });
    });
    if (waiting) {
      const started = this.queue.add(thread, waiting);
      if (this.history.get(thread)?.waiting && this.history.current.id === thread) {
        await this.showTab("agent"); // others go before: back to the list, to write another
        this.tasks.say(t("In the queue: it starts when there is room for it."));
        this.notify();
      }
      await started;
    }
    await this.flushCheck(thread);
  }

  /** Says something to the agent while it works in the open chat. */
  tell(text: string): void {
    if (text.trim()) {
      this.agent.tell(this.history.current.id, text.trim());
    }
  }

  private guideFor(root: string, text: string, files: string[]): string | undefined {
    if (!root) {
      return undefined;
    }
    return [readProjectNotes(root), this.guide.textFor(root, text, files)].filter(Boolean).join("\n\n") || undefined;
  }

  /** Whether the open conversation can take a message; if not, it says why. */
  private canSend(): boolean {
    if (this.history.current.waiting) {
      this.tasks.fail(t("This task waits its turn. To change it, use the pencil of the message."));
      this.notify();
      return false;
    }
    return this.tasks.canStart();
  }

  /** The turn of a task of the queue: the files, as they are now. */
  private async startTask(thread: string, { text, full, root, files, selection, active }: WaitingTask): Promise<void> {
    await this.withBusy(modeText("agent").working, async (_, task) => {
      const client = await this.ensureConnected();
      const context = { root, active, selection, problems: [], files: await this.context.reread(root, files.map((path) => ({ path, content: "" }))) };
      await this.assistant.work(client, task, { text, full, context, guide: this.guideFor(root, text, files) });
    }, thread);
    await this.flushCheck(thread);
  }

  /** Takes a task out of the queue. It stays in the list, to send it again. */
  unqueue(thread: string): void {
    this.queue.remove(thread);
    this.history.add({ role: "assistant", kind: "note", text: t("Taken out of the queue.") }, new Date(), thread);
    this.notify();
  }

  /** Gives the agent what is written in the box, or what the chat has talked about, with the chat itself. */
  async toAgent(text: string): Promise<void> {
    const chat = this.history.current;
    const said = conversationText(chat.entries, MAX_TEXT);
    if (chat.agent || (!text.trim() && !said)) {
      await this.setMode("agent");
      return;
    }
    await this.run(text.trim() || t("Do what we have talked about in the chat."), said ? { extra: said, label: t("the chat “{0}”", chat.title) } : undefined, "agent");
  }

  /** Changes a message already sent and sends it again: what came after it is deleted. */
  async resend(id: string, text: string): Promise<void> {
    const entry = this.history.all.find((e) => e.id === id);
    const thread = this.history.current;
    if (entry?.role !== "user" || entry.fixed || !this.tasks.canStart() || !(await this.leaveRounds(id, true))) {
      return;
    }
    this.queue.remove(thread.id);
    const attach = this.sent.get(id)?.attach;
    this.history.removeFrom(id);
    await this.run(text, attach, entry.mode as ModeId);
  }

  /** The agent goes back to one of the steps of its task, to do something else from there. */
  async goBack(id: string, index: number, text: string): Promise<void> {
    const saved = this.agent.at(id, index);
    const label = saved?.back?.points.at(-1)?.label;
    if (!saved || !text.trim() || !this.history.all.some((e) => e.id === id) || !this.canSend() || !(await this.leaveRounds(id, false))) {
      return;
    }
    const thread = this.history.current.id;
    this.history.add({ role: "user", mode: "agent", text: `${t("Back to: {0}", label ?? "")}\n${text.trim()}`, files: saved.files, root: saved.root, fixed: true });
    this.links.forget();
    await this.withBusy(modeText("agent").working, async (_, task) => {
      await this.assistant.work(await this.ensureConnected(), task, { resume: saved, instead: text.trim() });
    });
    await this.flushCheck(thread);
  }

  /**
   * What was proposed after a message is no longer wanted. If some of it is in the files already, the developer decides:
   * to undo it, or to keep it if `mayKeep`. Returns false if they change their mind. Without `drop`, what is only proposed stays.
   */
  private async leaveRounds(id: string, mayKeep: boolean, drop = true): Promise<boolean> {
    const thread = this.history.current.id;
    const after = this.history.all.slice(this.history.all.findIndex((e) => e.id === id));
    const written = after.filter((e) => e.role === "assistant" && e.kind === "proposal" && this.proposals.snapshots.has(e.id));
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
          await this.proposals.undoRound(round.id, false);
        }
      }
    }
    if (drop) {
      await this.proposals.drop(thread);
    }
    return true;
  }

  /** The latest message of the chat, if this is its answer and it can be asked again. */
  private askedFor(answerId: string): Extract<Entry, { role: "user" }> | undefined {
    const all = this.history.all;
    const question = [...all].reverse().find((e) => e.role === "user" && e.mode !== "check");
    return question?.role === "user" && !question.fixed && MODES.some((m) => m.id === question.mode)
      && all.indexOf(question) < all.findIndex((e) => e.id === answerId) && ratedKind(all, answerId) ? question : undefined;
  }

  /** Asks the latest message again because its answer was no good, saying why. The new answer takes its place. */
  async askAgain(answerId: string, reason: string, said: string): Promise<void> {
    const question = this.askedFor(answerId);
    if (!question || !this.tasks.canStart()) {
      return;
    }
    const thread = this.history.current.id;
    const agent = question.mode === "agent";
    if (!(await this.leaveRounds(question.id, true, agent))) {
      return;
    }
    const all = this.history.all;
    const live = this.proposals.of(thread);
    if (!agent && live && all.slice(all.indexOf(question)).some((e) => e.id === live.entry)) {
      await this.proposals.takeBack(thread);
    }
    const before = this.sent.get(question.id);
    const mode = before?.mode ?? question.mode as ModeId;
    const text = before?.text ?? (question.text === modeText(mode).label ? "" : question.text);
    this.queue.remove(thread);
    this.history.removeFrom(question.id);
    await this.run(text, before?.attach, mode, againText(reason, said));
    await this.proposals.showAgain(thread); // if nothing came, what was waiting from before goes back to the files
  }

  /** The agent's message of the open chat that stopped half way, if it can go on: nothing was asked after it. */
  private stoppedRun(): string | undefined {
    const last = [...this.history.all].reverse().find((e) => e.role === "user" ? e.mode !== "check" : e.kind === "agent");
    return !this.isBusy && last?.role === "assistant" && this.agent.canResume(last.id) ? last.id : undefined;
  }

  /** Goes on with what the agent was doing when it stopped, with all it knew. */
  async resume(): Promise<void> {
    const from = this.stoppedRun();
    const saved = from && this.agent.stopped(from);
    if (!from || !saved || !this.tasks.canStart()) {
      return;
    }
    const thread = this.history.current.id;
    this.history.add({ role: "user", mode: "agent", text: t("Go on from where it stopped"), files: saved.files, root: saved.root, fixed: true });
    this.links.forget();
    await this.withBusy(modeText("agent").working, async (_, task) => {
      await this.assistant.work(await this.ensureConnected(), task, { resume: saved, from });
    });
    await this.flushCheck(thread);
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
    if (before?.role === "assistant" && (before.kind === "answer" || (before.kind === "agent" && !this.agent.canResume(before.id)))) {
      at--;
    }
    const message = all[at];
    return message?.role === "user" && this.sent.has(message.id) ? message.id : undefined;
  }

  /** Sends again the message that failed or was cancelled, in place of it. */
  async retry(): Promise<void> {
    const id = this.failedMessage();
    const message = id && this.sent.get(id);
    if (!id || !message || this.isBusy) {
      return;
    }
    this.history.removeFrom(id);
    this.sent.delete(id);
    await this.run(message.text, message.attach, message.mode, message.again);
  }

  /** Opens a file named in a message, at its line. */
  openLink(entryId: string, text: string): Promise<void> {
    return this.guard(() => this.links.open(entryId, text));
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
    if (this.isBusy || !question || answer?.role !== "assistant" || answer.kind !== "answer") {
      return;
    }
    await this.guard(() => this.openAsked(question.files[0]));
    this.chatMode = "edit";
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
  async starter(action: string): Promise<void> {
    if (action === "explain") {
      await this.run(explainText(), undefined, "ask");
    } else if (action === "tests" || action === "review" || action === "document") {
      await this.run("", undefined, action);
    }
  }

  skipFirstSteps(): void {
    this.firstSteps.mark({ over: true });
    this.notify();
  }

  /** Asks why the last command of the terminal failed, or for a fix. */
  async helpWithFailure(fix: boolean): Promise<void> {
    if (!this.tasks.canStart()) {
      return;
    }
    const failure = this.context.takeFailure();
    if (!failure) {
      void vscode.window.showInformationMessage(t("No command has failed in the terminal lately. VS Code's shell integration has to be on for Patogramer to see it."));
      return;
    }
    const text = fix ? t("Fix what makes {0} fail.", failure.command) : t("Explain why {0} fails and how to fix it.", failure.command);
    await this.run(text, { extra: failedCommandText(failure), label: t("output of {0}", failure.command) }, fix ? this.fixMode : "ask");
  }

  dismissFailure(): void {
    this.context.takeFailure();
    this.notify();
  }

  /** Somebody who is not looking at the panel is told, only if they asked for it. */
  private async commandFailed(): Promise<void> {
    const failure = this.context.pendingFailure();
    if (settings().failureHelp !== "notice" || this.isPanelVisible() || !failure) {
      return;
    }
    const [explain, fix] = [t("Explain it"), t("Fix it")];
    const chosen = await vscode.window.showInformationMessage(t("{0} failed.", failure.command), explain, fix);
    if (chosen) {
      await vscode.commands.executeCommand("devfactory.openPanel");
      await this.helpWithFailure(chosen === fix);
    }
  }

  /** The server can pass on what the model wants to look at, and the developer lets it. */
  private get explores(): boolean {
    return this.explore && this.connection.streams && Boolean(this.connection.info?.features?.includes("tools"));
  }

  /** Reviews what is proposed, before it is applied. */
  async reviewProposal(): Promise<void> {
    const live = this.proposals.current;
    const diff = live?.conversation.changes.filter((c) => c.status === "pending").map((c) => c.unifiedDiff()).join("") ?? "";
    if (!live || !diff.trim()) {
      this.tasks.fail(t("There are no pending changes to review."));
      this.notify();
      return;
    }
    if (!this.tasks.canStart()) {
      return;
    }
    this.history.add({ role: "user", mode: "review", text: t("Review the proposal"), files: [] });
    await this.withBusy(t("Reviewing the proposal…"), async (_, task) => {
      await this.assistant.review(await this.ensureConnected(), task, {
        diff, request: "Review this proposed change before it is applied.", root: live.root, source: t("The proposal, before applying it"),
      });
    });
  }

  /** Asks for a fix of a finding of a review, or of all those left. */
  async fixFindings(entryId: string, index?: number): Promise<void> {
    const entry = this.history.find(entryId);
    if (entry?.role !== "assistant" || entry.kind !== "review" || !this.tasks.canStart()) {
      return;
    }
    const asked = entry.asked ?? [];
    const chosen = index === undefined ? entry.findings.map((_, i) => i).filter((i) => !asked.includes(i)) : entry.findings[index] ? [index] : [];
    if (!chosen.length) {
      return;
    }
    const findings = chosen.map((i) => entry.findings[i]);
    this.history.update(entryId, { asked: [...new Set([...asked, ...chosen])] } as Partial<Entry>);
    const [first] = findings;
    await this.run(findings.length === 1 ? t("Fix this, in {0}: {1}", `${first.path}:${first.line}`, first.message) : t("Fix the {0} findings of the review.", findings.length), {
      extra: findingsText(findings), label: t("the review"), about: { root: entry.root, files: [...new Set(findings.map((f) => f.path))] },
    }, this.fixMode);
  }

  /** Who fixes what a check or a review found: in a task of the agent, the agent. */
  private get fixMode(): ModeId {
    return this.history.current.agent ? "agent" : "fix";
  }

  // --- From Git (see core/conflicts and core/lineHistory) --------------------------------------------
  /** Proposes how to join both sides of the conflicts of these files, or of the open one, or of all of them. */
  async resolveConflicts(wanted: string[] = []): Promise<void> {
    if (!this.tasks.canStart()) {
      return;
    }
    await this.guard(async () => {
      const active = this.context.activeFile();
      const root = wanted.length ? this.context.rootFor(wanted[0]) : this.context.anyRoot;
      if (!root) {
        throw new Error(t("Open a folder or a file of the repository first."));
      }
      const read = async (relative: string) => (await readCurrent(vscode.Uri.file(toFull(root, relative)))) ?? "";
      const inConflict = async (names: string[]) => {
        const texts = await Promise.all(names.map(read));
        return names.filter((_, i) => conflictsIn(texts[i]).length);
      };
      const asked = wanted.length ? wanted.map((full) => toRelative(root, full)) : active && samePath(active.root, root) ? [active.relative] : [];
      let files = await inConflict(asked);
      if (!files.length && !wanted.length) {
        files = await inConflict(await conflictedFiles(root));
      }
      if (!files.length) {
        throw new Error(t("There are no conflict marks to resolve. If one side deleted the file and the other changed it, decide in Source Control whether it stays."));
      }
      const label = t("both sides in Git");
      const text = files.length === 1 ? t("Resolve the Git conflicts of {0}.", files[0]) : t("Resolve the Git conflicts of {0} files.", files.length);
      await this.run(text, { extra: await conflictText(root, files, MAX_FROM_GIT), label, about: { root, files } }, "edit");
    });
  }

  /** Asks why the selected lines, or that of the cursor, are as they are: their history in Git has the answer. */
  async whyIsThis(editor = vscode.window.activeTextEditor, range: vscode.Range | undefined = editor?.selection): Promise<void> {
    if (!this.tasks.canStart()) {
      return;
    }
    await this.guard(async () => {
      if (!editor || !range || editor.document.uri.scheme !== "file") {
        throw new Error(t("Open a file of a Git repository first."));
      }
      const full = editor.document.uri.fsPath;
      const root = this.context.rootFor(full);
      const relative = toRelative(root, full);
      if (mayHoldSecrets(relative)) {
        throw new Error(t("{0} may hold secrets: its history is not sent.", relative));
      }
      const start = range.start.line + 1;
      const end = range.end.character === 0 && range.end.line > range.start.line ? range.end.line : range.end.line + 1;
      const history = await lineHistory(root, relative, editor.document.getText(), start, end, MAX_FROM_GIT);
      if (!history) {
        throw new Error(t("No commit has these lines yet, so Git does not know where they come from."));
      }
      const lines = start === end ? `${start}` : `${start}–${end}`;
      this.select(editor, new vscode.Range(start - 1, 0, end - 1, 0));
      await this.run(t("Why is this like this? ({0}:{1})", relative, lines), { extra: history, label: t("history of the lines {0}", lines) }, "ask");
    });
  }

  // --- The project check -------------------------------------------------------------------------
  /** Every change of the round of a chat is decided: maybe run the check. */
  private decided(thread: string): void {
    this.firstSteps.mark({ kept: true });
    if (settings().checkAfterApply) {
      this.checkSoon.add(thread);
      void this.flushCheck(thread);
    }
  }

  private async flushCheck(thread: string): Promise<void> {
    if (!this.tasks.isBusy(thread) && this.checkSoon.delete(thread)) {
      await this.check.run(thread);
    }
  }

  checkCommand(): string | undefined {
    return this.check.command();
  }

  async runCheck(): Promise<void> {
    if (this.tasks.canStart()) {
      await this.check.run();
    }
  }

  /** Asks for a fix of what makes the check fail, with its output. */
  async fixCheck(entryId: string): Promise<void> {
    const entry = this.history.find(entryId);
    if (entry?.role !== "assistant" || entry.kind !== "check") {
      return;
    }
    await this.run(t("Fix what makes {0} fail.", entry.command), { extra: checkFailedText(entry), label: t("output of {0}", entry.command) }, this.fixMode);
  }

  // --- The proposal (see Proposals) ----------------------------------------------------------------
  undoRound(entryId: string, ask = true): Promise<void> {
    return this.proposals.undoRound(entryId, ask);
  }

  applyAll(): Promise<void> {
    return this.proposals.applyAll();
  }

  discardAll(): Promise<void> {
    return this.proposals.discardAll();
  }

  /** How many blocks of the live proposal are still shown in files. */
  blocksLeft(): number {
    return this.proposals.blocksLeft();
  }

  // --- Conversations (see Conversations) ---------------------------------------------------------------
  newConversation(): Promise<void> {
    return this.conversations.newConversation();
  }

  /** Another chat is on screen: with its own changes in the files. */
  private async chatOpened(): Promise<void> {
    this.halfWay.look(true);
    await this.proposals.chatOpened();
  }

  /** Deletes the open chat, or the one given. */
  deleteConversation(id?: string): Promise<void> {
    return this.conversations.remove(id);
  }

  async clearHistory(): Promise<void> {
    if (await this.conversations.clear()) {
      this.proposals.snapshots.clear();
      this.agent.forgetRuns();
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
    this.select(editor, range);
    await this.run(text, undefined, mode);
  }

  /** Selects whole lines, that go with the next message. */
  select(editor: vscode.TextEditor, range: vscode.Range): void {
    const document = editor.document;
    const end = document.lineAt(Math.min(document.lineCount - 1, range.end.line)).range.end;
    editor.selection = new vscode.Selection(new vscode.Position(range.start.line, 0), end);
    this.context.lastEditor = editor;
    this.context.includeActive = true;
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

  // --- The panel ---------------------------------------------------------------------------------
  handle(message: PanelMessage): Promise<void> {
    return handleMessage(this, message);
  }

  notifySoon(): void {
    this.redraw ??= setTimeout(() => this.notify(), SOON_MS);
  }

  /** Redraws the panel (also after the language changes). */
  notify(): void {
    clearTimeout(this.redraw);
    this.redraw = undefined;
    this.updateStatusItem();
    this.halfWay?.look();
    this.changed.fire();
  }

  private updateStatusItem(): void {
    const { text, tooltip } = this.connection.describeStatus(this.tasks.label);
    this.statusItem.text = text;
    this.statusItem.tooltip = tooltip;
    this.statusItem.show();
    this.typing.refresh();
  }

  /** What the webview draws. Only data: no tokens. */
  state() {
    const now = settings();
    const { agentPermissions, agentPlan, agentReview, agentTestFirst, agentHelpers, agentMixModels, agentModel, agentMaxTokens, completions, model, firstSteps, proposalMode: decides } = now;
    const features = this.connection.info?.features ?? [];
    const { current, chats } = this.history;
    return {
      language: getLanguage(),
      modes: MODES.map(({ id, optional }) => ({ id, label: modeText(id).label, placeholder: modeText(id).placeholder, optional: Boolean(optional), quick: QUICK_MODES.includes(id), agent: AGENT_MODES.includes(id) })),
      tab: current.agent ? "agent" : "chat",
      /** The Agent tab with no task open: its list. */
      listing: Boolean(current.agent) && !current.entries.length,
      agentTasks: this.agentTasks(),
      mode: this.mode,
      proposalMode: decides,
      agentPermissions,
      agentPlan: { available: features.includes("agent_plan"), on: agentPlan },
      agentReview,
      agentTestFirst,
      agentHelpers,
      agentMixModels,
      agentModel,
      agentLevel: levelOf(now, [...(this.connection.choosesModel ? [] : ["agentModel", "agentMixModels"] as const), ...(agentPermissions === "auto" || !features.includes("agent_plan") ? ["agentPlan"] as const : [])]),
      agentEstimate: this.estimateView(),
      lesson: this.corrections.lesson,
      moment: this.halfWay.moment,
      typing: this.typing.view(),
      listens: this.agent.listens(current.id),
      agentMaxTokens,
      completions: { available: features.includes("complete"), on: completions },
      model: { available: this.connection.choosesModel, chosen: model, names: this.connection.who?.models ?? {} },
      rates: features.includes("feedback"),
      update: this.newVersion(),
      firstSteps: firstSteps ? this.firstSteps.view(this.connection.ready) : undefined,
      connection: this.connection.view(),
      ...this.tasks.view(),
      ...this.context.view(),
      ...this.pages.view(),
      thread: { title: current.title, count: chats.length, tokens: current.tokens ?? 0 },
      focus: this.conversations.takeFocus(),
      check: this.checkCommand() ?? "",
      guide: this.guide.view(),
      explore: { available: this.connection.streams && features.includes("tools"), on: this.explore },
      history: this.historyView(),
      resume: this.stoppedRun() !== undefined,
      waiting: current.waiting && { id: current.id, paused: this.queue.isPaused(current.id) },
      proposal: this.proposals.view(),
    };
  }

  /** What a task usually takes here, for the Agent tab. */
  private estimateView() {
    const usual = this.agent.estimate();
    const [from, to] = usual?.seconds.map(duration) ?? [];
    return usual && { tasks: usual.tasks, tokens: usual.tokens, time: from === to ? from : `${from} – ${to}` };
  }

  /** The tasks of the agent, those that need the developer first, and what each one is at. */
  private agentTasks(): unknown[] {
    const order = { asking: 0, decide: 1, working: 2, waiting: 3, stopped: 4, failed: 5, finished: 6 };
    const queue = this.queue.waiting.map((t) => t.id);
    return this.history.agentTasks.map((thread) => ({
      id: thread.id, title: thread.title, updated: thread.updated, tokens: thread.tokens ?? 0,
      ...this.taskState(thread),
      ...(thread.waiting && { place: queue.indexOf(thread.id) + 1, paused: this.queue.isPaused(thread.id) }),
    })).sort((a, b) => order[a.state] - order[b.state]);
  }

  private taskState(thread: Thread): { state: "asking" | "decide" | "working" | "waiting" | "stopped" | "failed" | "finished"; label?: string; [more: string]: unknown } {
    const doing = this.tasks.doing(thread.id);
    const agent = thread.entries.filter((e) => e.role === "assistant" && e.kind === "agent").at(-1);
    if (doing) {
      const { label, started, asking } = doing;
      const own = agent?.role === "assistant" && agent.kind === "agent" && agent.streaming ? agent : undefined;
      return {
        state: asking ? "asking" : "working", label, started, prompt: asking,
        steps: own?.plan.length, done: own?.plan.filter((step) => step.status === "done").length, doing: own?.live?.command ?? own?.looked.at(-1),
      };
    }
    if (thread.waiting) {
      return { state: "waiting" };
    }
    if (this.proposals.of(thread.id)?.conversation.changes.some((c) => c.status === "pending")) {
      return { state: "decide" };
    }
    const last = thread.entries.filter((e) => e.role === "assistant").at(-1);
    return { state: agent && this.agent.canResume(agent.id) ? "stopped" : last?.kind === "error" || last?.kind === "note" && !agent ? "failed" : "finished" };
  }

  private historyView(): unknown[] {
    const failed = this.failedMessage() !== undefined && this.history.all.at(-1)?.id;
    const again = (id: string) => (!this.isBusy && this.askedFor(id) ? { again: true } : {});
    return this.history.all.map((entry) => {
      if (entry.role === "assistant" && "rating" in entry && entry.rating === false) {
        entry = { ...entry, ...again(entry.id) };
      }
      if (entry.role === "user") {
        return entry.files.length ? { ...entry, links: this.links.of(entry) } : entry;
      }
      switch (entry.kind) {
        case "proposal":
          return { ...entry, ...this.proposals.entryView(entry), links: this.links.of(entry) };
        case "answer":
          return entry.streaming ? entry : { ...entry, doable: this.questionOf(entry.id) !== undefined, links: this.links.of(entry) };
        case "agent":
          return entry.streaming ? entry : { ...entry, links: this.links.of(entry), points: this.agent.canGoBack(entry.id) ? entry.points : [] };
        case "review":
          return { ...entry, links: this.links.of(entry) };
        default:
          return entry.id === failed ? { ...entry, retry: true } : entry;
      }
    });
  }
}

import * as path from "node:path";
import * as vscode from "vscode";
import { Agent } from "./agent";
import { Assistant } from "./assistant";
import { ChatLinks } from "./chatLinks";
import { Connection } from "./connection";
import { ContextFiles } from "./contextFiles";
import { Conversations } from "./conversations";
import { FirstSteps, FirstStepsRecord } from "./core/firstSteps";
import { ChatHistory, Entry } from "./core/history";
import { getLanguage, t } from "./core/i18n";
import { notesFile } from "./core/notes";
import { ratedKind } from "./core/ratings";
import { newVersion } from "./core/releases";
import { FileStore, SavedRun } from "./core/savedRuns";
import { ApiError, DevFactoryApi } from "./core/serverClient";
import { SuggestionDays, Suggestions } from "./core/suggestions";
import { systemNotice } from "./core/systemNotice";
import { CorrectionWatch } from "./correctionWatch";
import { rememberIn } from "./databaseConsent";
import { GitWriter } from "./gitWriter";
import { HalfWay } from "./halfWay";
import { describe, Host, settings, Task } from "./host";
import { Messenger } from "./messenger";
import { Pages } from "./pages";
import { handleMessage, PanelMessage } from "./panelMessages";
import { PanelState } from "./panelState";
import { Preferences } from "./preferences";
import { ProjectCheck } from "./projectCheck";
import { ProjectGuide } from "./projectGuide";
import { Proposals } from "./proposals";
import { Shortcuts } from "./shortcuts";
import { Tabs } from "./tabs";
import { TaskQueue } from "./taskQueue";
import { Tasks } from "./tasks";
import { TypingHelp } from "./typingHelp";

const HISTORY_KEY = "devfactory.history";
/** Drawing the panel for each word that arrives would be too much. */
const SOON_MS = 60;
/** The new version that the developer does not want to hear about again. */
const DISMISSED_KEY = "devfactory.dismissedVersion";

/** How many suggestions while typing were accepted, by day. */
const SUGGESTIONS_KEY = "devfactory.suggestionCounts";
/** How far the developer is in the first steps. */
const FIRST_STEPS_KEY = "devfactory.firstSteps";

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
  readonly halfWay: HalfWay;
  readonly pages: Pages;
  readonly typing: TypingHelp;
  readonly corrections: CorrectionWatch;
  readonly assistant: Assistant;
  readonly agent: Agent;
  readonly check: ProjectCheck;
  readonly links: ChatLinks;
  readonly tabs = new Tabs(this);
  readonly messenger = new Messenger(this);
  readonly shortcuts = new Shortcuts(this);
  readonly preferences = new Preferences(this);
  readonly panelState = new PanelState(this);

  private readonly statusItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private redraw: NodeJS.Timeout | undefined;

  /** The model may look at the project by itself. */
  explore = vscode.workspace.getConfiguration("devfactory").get<boolean>("exploreProject", true);
  /** Whether the panel is on screen, to say elsewhere that it needs an answer. */
  isPanelVisible: () => boolean = () => true;
  /** The chats whose changes are all decided: their check runs as soon as nothing else does there. */
  private readonly checkSoon = new Set<string>();
  readonly firstSteps: FirstSteps;

  constructor(readonly extension: vscode.ExtensionContext) {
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
    this.queue = new TaskQueue(() => this.history, this.tasks, (thread, waiting) => this.messenger.startTask(thread, waiting));
    this.context = new ContextFiles(this, () => void this.shortcuts.commandFailed());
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
    rememberIn(extension.workspaceState);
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

  ensureConnected(): Promise<DevFactoryApi> {
    return this.connection.ensureConnected();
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
  newVersion() {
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

  setExplore(on: boolean): void {
    this.explore = on;
    this.notify();
  }

  /** Opens a file named in a message, at its line. */
  openLink(entryId: string, text: string): Promise<void> {
    return this.guard(() => this.links.open(entryId, text));
  }

  skipFirstSteps(): void {
    this.firstSteps.mark({ over: true });
    this.notify();
  }

  /** The server can pass on what the model wants to look at, and the developer lets it. */
  get explores(): boolean {
    return this.explore && this.connection.streams && Boolean(this.connection.info?.features?.includes("tools"));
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

  async flushCheck(thread: string): Promise<void> {
    if (!this.tasks.isBusy(thread) && this.checkSoon.delete(thread)) {
      await this.check.run(thread);
    }
  }

  async runCheck(): Promise<void> {
    if (this.tasks.canStart()) {
      await this.check.run();
    }
  }

  /** Another chat is on screen: with its own changes in the files. */
  async chatOpened(): Promise<void> {
    this.halfWay.look(true);
    await this.proposals.chatOpened();
  }

  async clearHistory(): Promise<void> {
    if (await this.conversations.clear()) {
      this.proposals.snapshots.clear();
      this.agent.forgetRuns();
    }
  }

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
}

import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { DemoClient } from "./core/demo";
import { FoundrySession, sessionKey } from "./core/foundrySession";
import { FoundrySignIn } from "./core/foundrySignIn";
import { getLanguage, t } from "./core/i18n";
import type { Job, JobSummary, Review, Selection, ServerInfo, SourceFile, WhoAmI } from "./core/models";
import { PendingChange, ProposalConversation } from "./core/proposal";
import { ApiError, CancelledError, DevFactoryApi, ServerClient } from "./core/serverClient";
import {
  MAX_CONTEXT_CHARS, MAX_FILES, findRoot, gitDiff, isTextFile, mayHoldSecrets, samePath, toRelative,
} from "./core/workspace";
import { ProposalContentProvider, applyChange, openAtLine, readCurrent, showDiff } from "./editorOps";

export type ModeId = "ask" | "edit" | "tests" | "fix" | "refactor" | "document" | "review" | "job";

interface Mode {
  id: ModeId;
  kind?: string;
  /** Can be sent with an empty text box. */
  optional?: boolean;
}

export const MODES: Mode[] = [
  { id: "ask" },
  { id: "edit", kind: "edit" },
  { id: "tests", kind: "tests", optional: true },
  { id: "fix", kind: "fix" },
  { id: "refactor", kind: "refactor", optional: true },
  { id: "document", kind: "document", optional: true },
  { id: "review", optional: true },
  { id: "job" },
];

function modeText(id: ModeId): { label: string; placeholder: string; working: string } {
  switch (id) {
    case "ask":
      return { label: t("Ask"), placeholder: t("What do you want to know about this code?"), working: t("Thinking about the answer…") };
    case "edit":
      return { label: t("Edit"), placeholder: t("Describe the change you want…"), working: t("Preparing the proposal…") };
    case "tests":
      return { label: t("Tests"), placeholder: t("(Optional) which cases to test…"), working: t("Writing the tests…") };
    case "fix":
      return { label: t("Fix"), placeholder: t("Describe the bug or paste the error…"), working: t("Looking for the fix…") };
    case "refactor":
      return { label: t("Refactor"), placeholder: t("(Optional) what to improve…"), working: t("Preparing the refactoring…") };
    case "document":
      return { label: t("Document"), placeholder: t("(Optional) what to document…"), working: t("Writing the documentation…") };
    case "review":
      return { label: t("Review changes"), placeholder: t("(Optional) what to look at…"), working: t("Reviewing the changes…") };
    case "job":
      return { label: t("Full task"), placeholder: t("Describe the full task (it runs on the server)…"), working: t("Sending the task…") };
  }
}

const API_TOKEN_KEY = "devfactory.apiToken";
const SENT_SECRETS_OK = new Set<string>();

interface ContextFile {
  full: string;
  relative: string;
}

interface JobView {
  id: string;
  status: string;
  text: string;
  progress: string[];
  finished: boolean;
}

type Message = { type: string; [key: string]: unknown };

/** Everything the panel shows, and every action it offers. */
export class Controller implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  readonly proposals: ProposalContentProvider;
  private readonly statusItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];

  private client: DevFactoryApi | undefined;
  private demo = false;
  private info: ServerInfo | undefined;
  private who: WhoAmI | undefined;
  private session: FoundrySession | undefined;
  private signInHelper: FoundrySignIn | undefined;
  private connectionError = "";

  mode: ModeId = "ask";
  private busy: { label: string; abort: AbortController } | undefined;
  private status = "";
  private error = "";
  private root: string | undefined;
  private contextFiles: ContextFile[] = [];
  private includeActive = true;
  private lastEditor: vscode.TextEditor | undefined;

  private answer: { question: string; text: string } | undefined;
  private conversation: ProposalConversation | undefined;
  private review: (Review & { source: string }) | undefined;
  private job: JobView | undefined;
  private jobFollow: AbortController | undefined;
  private jobs: JobSummary[] | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.proposals = new ProposalContentProvider((id) => this.conversation?.changes.find((c) => c.id === id));
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    this.statusItem.command = "devfactory.openPanel";
    this.lastEditor = vscode.window.activeTextEditor;
    this.disposables.push(
      this.changed,
      this.statusItem,
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && editor.document.uri.scheme === "file") {
          this.lastEditor = editor;
          this.notify();
        }
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.textEditor === this.lastEditor) {
          this.notify();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("devfactory.serverUrl") || event.affectsConfiguration("devfactory.demoMode")) {
          this.disconnect();
          this.clearResults();
          this.job = undefined;
          void this.connect(true);
        }
      }),
    );
    this.updateStatusItem();
  }

  dispose(): void {
    this.busy?.abort.abort();
    this.jobFollow?.abort();
    this.disposables.forEach((d) => d.dispose());
  }

  // --- Connection ------------------------------------------------------------------------------
  private settings() {
    const config = vscode.workspace.getConfiguration("devfactory");
    return {
      serverUrl: config.get<string>("serverUrl", "http://localhost:8080"),
      demo: config.get<boolean>("demoMode", false),
      remember: config.get<boolean>("rememberSignIn", true),
      languages: config.get<string>("languages", "en").split(/[\s,;]+/).filter(Boolean),
      saveAfterApply: config.get<boolean>("saveAfterApply", false),
    };
  }

  private disconnect(): void {
    this.jobFollow?.abort();
    this.client = undefined;
    this.demo = false;
    this.info = undefined;
    this.who = undefined;
    this.session = undefined;
    this.signInHelper = undefined;
    this.connectionError = "";
  }

  private async tokenFor(forceRefresh: boolean): Promise<string | undefined> {
    if (this.session && this.signInHelper) {
      const token = await this.session.getAccessToken(this.signInHelper, forceRefresh);
      if (token) {
        return token;
      }
    }
    if (this.info?.auth !== "user") {
      return (await this.context.secrets.get(API_TOKEN_KEY)) || process.env.DEVFACTORY_API_TOKEN || undefined;
    }
    return undefined;
  }

  /** Reads the server's settings and who we are (or starts the demo). `quiet` keeps errors in the panel only. */
  async connect(quiet = false): Promise<boolean> {
    const settings = this.settings();
    try {
      this.disconnect();
      if (settings.demo) {
        const demo = new DemoClient();
        this.client = demo;
        this.demo = true;
        this.info = await demo.info();
        this.who = await demo.whoami();
        return true;
      }
      const client = new ServerClient(settings.serverUrl, (force) => this.tokenFor(force));
      const info = await client.info();
      this.client = client;
      this.info = info;
      if (info.foundry) {
        this.signInHelper = new FoundrySignIn(info.foundry);
        this.session = new FoundrySession(this.context.secrets, sessionKey(info.foundry.url), settings.remember);
      }
      await this.refreshWho();
      return true;
    } catch (error) {
      this.connectionError = describe(error);
      if (!quiet) {
        void vscode.window.showErrorMessage(`DevFactory: ${this.connectionError}`, t("Try demo mode")).then((choice) => {
          if (choice) {
            void this.setDemo(true);
          }
        });
      }
      return false;
    } finally {
      this.notify();
    }
  }

  /** Turns demo mode on or off (a user setting, so it is kept across windows). */
  async setDemo(on: boolean): Promise<void> {
    await vscode.workspace.getConfiguration("devfactory").update("demoMode", on, vscode.ConfigurationTarget.Global);
    // onDidChangeConfiguration reconnects.
  }

  async toggleDemo(): Promise<void> {
    await this.setDemo(!this.settings().demo);
  }

  private async refreshWho(): Promise<void> {
    this.who = undefined;
    if (!this.client) {
      return;
    }
    const canSend = (this.session && (await this.session.isSignedIn())) || (this.info?.auth !== "user" && (await this.tokenFor(false)));
    if (!canSend && this.info?.foundry) {
      return; // nothing to send yet: the panel offers the Foundry sign-in
    }
    try {
      this.who = await this.client.whoami();
    } catch (error) {
      if (!(error instanceof ApiError && error.needsSignIn)) {
        throw error;
      }
    }
  }

  private async ensureConnected(): Promise<DevFactoryApi> {
    if (!this.client && !(await this.connect())) {
      throw new Error(this.connectionError || t("There is no connection to the server."));
    }
    return this.client!;
  }

  async signIn(): Promise<void> {
    await this.ensureConnected();
    if (this.demo) {
      void vscode.window.showInformationMessage(t("Demo mode does not need a sign-in."));
      return;
    }
    if (!this.session || !this.signInHelper) {
      void vscode.window.showInformationMessage(t("This server does not use the Foundry sign-in: use the API token (DevFactory: Save the API token)."));
      return;
    }
    const session = this.session;
    const helper = this.signInHelper;
    await this.withBusy(t("Waiting for the sign-in in the browser…"), async (signal) => {
      await session.signIn(helper, (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)), signal);
      await this.refreshWho();
      this.status = this.who ? t("Signed in as {0}.", this.who.user) : t("Signed in.");
    });
  }

  async signOut(): Promise<void> {
    await this.session?.signOut();
    if (!this.demo) {
      this.who = undefined;
    }
    this.status = t("Signed out of Foundry.");
    this.notify();
  }

  async setApiToken(): Promise<void> {
    const token = await vscode.window.showInputBox({
      title: t("DevFactory API token"),
      prompt: t("Only for servers in service or mixed mode. It is kept in the system's secure store. Leave it empty to delete it."),
      password: true,
      ignoreFocusOut: true,
    });
    if (token === undefined) {
      return;
    }
    if (token.trim()) {
      await this.context.secrets.store(API_TOKEN_KEY, token.trim());
    } else {
      await this.context.secrets.delete(API_TOKEN_KEY);
    }
    await this.connect();
  }

  // --- Context -----------------------------------------------------------------------------------
  private activeFile(): ContextFile | undefined {
    const editor = this.lastEditor;
    if (!editor || editor.document.uri.scheme !== "file" || editor.document.isClosed) {
      return undefined;
    }
    const full = editor.document.uri.fsPath;
    const root = this.root ?? this.rootFor(full);
    try {
      return { full, relative: toRelative(root, full) };
    } catch {
      return undefined;
    }
  }

  private rootFor(full: string): string {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(full));
    return findRoot(full, folder?.uri.fsPath);
  }

  async addFiles(uris?: vscode.Uri[]): Promise<void> {
    if (!uris?.length) {
      uris = await vscode.window.showOpenDialog({
        canSelectMany: true,
        openLabel: t("Add to context"),
        defaultUri: this.root ? vscode.Uri.file(this.root) : vscode.workspace.workspaceFolders?.[0]?.uri,
      });
    }
    for (const uri of uris ?? []) {
      if (uri.scheme !== "file") {
        continue;
      }
      const full = uri.fsPath;
      const root = this.rootFor(full);
      if (this.root && !samePath(root, this.root)) {
        this.contextFiles = [];
        this.status = t("{0} is in another repository: a new context was started.", path.basename(full));
      }
      this.root = root;
      const relative = toRelative(root, full);
      if (this.contextFiles.some((f) => samePath(f.full, full))) {
        continue;
      }
      if (this.contextFiles.length >= MAX_FILES) {
        this.status = t("At most {0} files in the context.", MAX_FILES);
        break;
      }
      if (!isTextFile(full)) {
        this.status = t("{0} does not look like a text file, or it is too large.", relative);
        continue;
      }
      this.contextFiles.push({ full, relative });
    }
    this.resetConversation();
    this.notify();
  }

  removeFile(relative: string): void {
    this.contextFiles = this.contextFiles.filter((f) => f.relative !== relative);
    if (this.contextFiles.length === 0) {
      this.root = undefined;
    }
    this.resetConversation();
    this.notify();
  }

  /** The files to send (active file first) and the selection, after asking about possible secrets. */
  private async readContext(): Promise<{ root: string; files: SourceFile[]; selection?: Selection }> {
    const items = [...this.contextFiles];
    const active = this.includeActive ? this.activeFile() : undefined;
    if (active && !items.some((f) => samePath(f.full, active.full))) {
      items.unshift(active);
    }
    if (items.length === 0) {
      throw new Error(t("Open a file or add some to the context (\"Add files…\" or right click → DevFactory)."));
    }
    const root = this.root ?? this.rootFor(items[0].full);
    const files: SourceFile[] = [];
    let total = 0;
    for (const item of items.slice(0, MAX_FILES)) {
      if (!this.demo && mayHoldSecrets(item.relative) && !SENT_SECRETS_OK.has(item.full)) {
        const send = t("Send anyway");
        const choice = await vscode.window.showWarningMessage(
          t("{0} may hold secrets.", item.relative),
          { modal: true, detail: t("Its content would be sent to the DevFactory server and to the Foundry model.") },
          send,
        );
        if (choice !== send) {
          continue;
        }
        SENT_SECRETS_OK.add(item.full);
      }
      const text = await readCurrent(vscode.Uri.file(item.full));
      if (text === undefined) {
        continue;
      }
      total += text.length;
      files.push({ path: item.relative, content: text });
    }
    if (files.length === 0) {
      throw new Error(t("There are no files left to send."));
    }
    if (total > MAX_CONTEXT_CHARS) {
      throw new Error(t("The context has {0} characters and the limit is {1}: remove a file.", total, MAX_CONTEXT_CHARS));
    }
    let selection: Selection | undefined;
    const editor = this.lastEditor;
    if (active && editor && !editor.selection.isEmpty && files.some((f) => f.path === active.relative)) {
      const { start, end } = editor.selection;
      const endLine = end.character === 0 && end.line > start.line ? end.line : end.line + 1;
      selection = { path: active.relative, text: editor.document.getText(editor.selection), start_line: start.line + 1, end_line: endLine };
    }
    this.root = root;
    return { root, files, selection };
  }

  // --- Running -----------------------------------------------------------------------------------
  setMode(mode: ModeId): void {
    if (MODES.some((m) => m.id === mode) && mode !== this.mode) {
      const kind = MODES.find((m) => m.id === mode)?.kind;
      if (kind && this.conversation && this.conversation.kind !== kind) {
        this.resetConversation();
      }
      this.mode = mode;
      this.notify();
    }
  }

  private async withBusy(label: string, action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.busy) {
      void vscode.window.showInformationMessage(t("DevFactory is already working: wait or press Cancel."));
      return;
    }
    const abort = new AbortController();
    this.busy = { label, abort };
    this.error = "";
    this.status = "";
    this.notify();
    try {
      await action(abort.signal);
    } catch (error) {
      if (error instanceof CancelledError || abort.signal.aborted) {
        this.status = t("Cancelled.");
      } else {
        this.error = describe(error);
        if (error instanceof ApiError && error.needsSignIn && this.session) {
          this.who = undefined;
          void vscode.window.showWarningMessage(`DevFactory: ${this.error}`, t("Sign in to Foundry")).then((choice) => {
            if (choice) {
              void this.signIn();
            }
          });
        }
      }
    } finally {
      this.busy = undefined;
      this.notify();
    }
  }

  cancel(): void {
    this.busy?.abort.abort();
  }

  /** Sends the text box with the current mode. */
  async run(text: string): Promise<void> {
    const mode = MODES.find((m) => m.id === this.mode)!;
    const input = text.trim();
    if (!input && !mode.optional) {
      this.error = mode.id === "ask" ? t("Write the question.") : t("Describe what you want.");
      this.notify();
      return;
    }
    await this.withBusy(modeText(mode.id).working, async (signal) => {
      const client = await this.ensureConnected();
      if (mode.id === "ask") {
        const { files, selection } = await this.readContext();
        const response = await client.ask({ question: input, files, selection }, signal);
        this.clearResults();
        this.answer = { question: input, text: response.answer };
        this.status = this.demo ? "" : t("{0} tokens.", response.tokens);
      } else if (mode.kind) {
        await this.propose(client, mode.kind, input, signal);
      } else if (mode.id === "review") {
        await this.reviewChanges(client, input, signal);
      } else {
        await this.startJob(client, input, signal);
      }
    });
  }

  private async propose(client: DevFactoryApi, kind: string, instruction: string, signal: AbortSignal): Promise<void> {
    let conversation = this.conversation;
    if (!conversation || conversation.kind !== kind) {
      const { files, selection } = await this.readContext();
      conversation = new ProposalConversation(kind, files, selection);
    }
    const proposal = await client.propose(conversation.request(instruction), signal);
    conversation.accept(instruction, proposal);
    this.clearResults();
    this.conversation = conversation;
    const count = conversation.changes.length;
    this.status = count === 0
      ? t("No changes proposed.")
      : t("{0} file(s) with changes. Check the diff and apply what you want; write another instruction to refine it.", count);
  }

  private async reviewChanges(client: DevFactoryApi, request: string, signal: AbortSignal): Promise<void> {
    const start = this.root ?? this.activeFile()?.full ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!start) {
      throw new Error(t("Open a folder or a file of the repository so DevFactory knows what to review."));
    }
    const root = this.root ?? this.rootFor(start);
    if (!fs.existsSync(path.join(root, ".git"))) {
      throw new Error(t("{0} is not a Git repository.", root));
    }
    const diff = await gitDiff(root, MAX_CONTEXT_CHARS, signal);
    if (!diff.trim()) {
      throw new Error(t("There are no uncommitted changes in the repository."));
    }
    const review = await client.review({ diff, request, files: [] }, signal);
    this.clearResults();
    this.root = root;
    this.review = { ...review, source: t("Your uncommitted changes") };
    this.status = t("{0} finding(s).", review.findings.length);
  }

  async reviewProposal(): Promise<void> {
    const conversation = this.conversation;
    const diff = conversation?.changes.filter((c) => c.status === "pending").map((c) => c.unifiedDiff()).join("") ?? "";
    if (!diff.trim()) {
      this.error = t("There are no pending changes to review.");
      this.notify();
      return;
    }
    await this.withBusy(t("Reviewing the proposal…"), async (signal) => {
      const client = await this.ensureConnected();
      const review = await client.review({ diff, request: "Review this proposed change before it is applied.", files: [] }, signal);
      this.review = { ...review, source: t("The proposal, before applying it") };
      this.status = t("{0} finding(s).", review.findings.length);
    });
  }

  // --- Proposal actions ------------------------------------------------------------------------
  private change(id: string): PendingChange | undefined {
    return this.conversation?.changes.find((c) => c.id === id);
  }

  async showDiff(id: string): Promise<void> {
    const pending = this.change(id);
    if (pending && this.root) {
      await this.guard(() => showDiff(this.root!, pending, this.proposals));
    }
  }

  async apply(id: string): Promise<void> {
    const pending = this.change(id);
    if (!pending || pending.status !== "pending" || !this.root || !this.conversation) {
      return;
    }
    try {
      const save = this.settings().saveAfterApply;
      if (await applyChange(this.root, pending, save)) {
        this.conversation.markApplied(pending);
        this.status = save ? t("Applied and saved: {0}.", pending.path) : t("Applied: {0}. Save with Ctrl+S (Ctrl+Z undoes it).", pending.path);
      }
    } catch (error) {
      pending.status = "failed";
      pending.error = describe(error);
      this.error = pending.error;
    }
    this.notify();
  }

  async applyAll(): Promise<void> {
    for (const pending of this.conversation?.changes.filter((c) => c.status === "pending") ?? []) {
      await this.apply(pending.id);
      if (pending.status === "pending") {
        break; // the developer said no: stop asking
      }
    }
  }

  discard(id: string): void {
    const pending = this.change(id);
    if (pending && pending.status === "pending" && this.conversation) {
      this.conversation.discard(pending);
      this.notify();
    }
  }

  discardAll(): void {
    for (const pending of this.conversation?.changes.filter((c) => c.status === "pending") ?? []) {
      this.conversation!.discard(pending);
    }
    this.notify();
  }

  resetConversation(): void {
    this.conversation = undefined;
  }

  async openFinding(index: number): Promise<void> {
    const finding = this.review?.findings[index];
    if (finding && this.root) {
      await this.guard(() => openAtLine(this.root!, finding.path, finding.line));
    }
  }

  // --- Full tasks --------------------------------------------------------------------------------
  private async startJob(client: DevFactoryApi, prompt: string, signal: AbortSignal): Promise<void> {
    const job = await client.createJob({ prompt, languages: this.settings().languages }, signal);
    this.clearResults();
    void this.followJob(job.id);
  }

  async followJob(id: string): Promise<void> {
    const client = await this.ensureConnected();
    this.jobFollow?.abort();
    const follow = new AbortController();
    this.jobFollow = follow;
    this.job = { id, status: "queued", text: t("Queued…"), progress: [], finished: false };
    this.notify();
    while (!follow.signal.aborted) {
      let job: Job;
      try {
        job = await client.getJob(id, follow.signal);
      } catch (error) {
        if (!follow.signal.aborted && this.job?.id === id) {
          this.job.text = t("Cannot read the task: {0}", describe(error));
          this.job.finished = true;
          this.notify();
        }
        return;
      }
      if (this.job?.id !== id) {
        return;
      }
      this.job.status = job.status;
      this.job.progress = job.progress.map((line) => (line.length > 26 && line[10] === "T" ? `${line.slice(11, 19)} ${line.slice(26)}` : line));
      this.job.text = jobText(job, this.demo);
      this.job.finished = ["done", "error", "cancelled"].includes(job.status);
      this.notify();
      if (this.job.finished) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, this.demo ? 500 : 3000));
    }
  }

  async cancelJob(): Promise<void> {
    const job = this.job;
    if (job && !job.finished) {
      await this.guard(async () => {
        await (await this.ensureConnected()).cancelJob(job.id);
        job.text = t("Cancelling…");
      });
    }
  }

  async downloadJob(): Promise<void> {
    const job = this.job;
    if (!job?.finished) {
      return;
    }
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(this.root ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "", `devfactory-${job.id}.zip`)),
      filters: { Zip: ["zip"] },
      saveLabel: t("Save the result"),
    });
    if (!target) {
      return;
    }
    await this.withBusy(t("Downloading the result…"), async (signal) => {
      const bytes = await (await this.ensureConnected()).downloadArtifacts(job.id, signal);
      await vscode.workspace.fs.writeFile(target, bytes);
      this.status = t("Saved to {0}.", target.fsPath);
      const reveal = t("Show in folder");
      void vscode.window.showInformationMessage(t("Task result saved to {0}.", target.fsPath), reveal).then((choice) => {
        if (choice) {
          void vscode.commands.executeCommand("revealFileInOS", target);
        }
      });
    });
  }

  async listJobs(): Promise<void> {
    await this.withBusy(t("Loading your tasks…"), async (signal) => {
      const { jobs } = await (await this.ensureConnected()).listJobs(signal);
      this.jobs = jobs.slice(0, 15);
      this.status = jobs.length ? "" : t("You have no tasks on the server.");
    });
  }

  // --- Panel plumbing ------------------------------------------------------------------------
  private clearResults(): void {
    this.answer = undefined;
    this.review = undefined;
    this.conversation = undefined;
    this.jobs = undefined;
  }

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
        if (!this.client && !this.connectionError) {
          void this.connect(true);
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
      case "signIn":
        await this.signIn();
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
      case "cancel":
        this.cancel();
        break;
      case "addFiles":
        await this.addFiles();
        break;
      case "removeFile":
        this.removeFile(String(message.path));
        break;
      case "includeActive":
        this.includeActive = Boolean(message.value);
        this.resetConversation();
        this.notify();
        break;
      case "diff":
        await this.showDiff(id);
        break;
      case "apply":
        await this.apply(id);
        break;
      case "discard":
        this.discard(id);
        break;
      case "applyAll":
        await this.applyAll();
        break;
      case "discardAll":
        this.discardAll();
        break;
      case "reviewProposal":
        await this.reviewProposal();
        break;
      case "newConversation":
        this.clearResults();
        this.status = t("New conversation.");
        this.notify();
        break;
      case "finding":
        await this.openFinding(Number(message.index));
        break;
      case "cancelJob":
        await this.cancelJob();
        break;
      case "downloadJob":
        await this.downloadJob();
        break;
      case "listJobs":
        await this.listJobs();
        break;
      case "followJob":
        this.jobs = undefined;
        void this.followJob(id);
        break;
      case "copy":
        await vscode.env.clipboard.writeText(this.answer?.text ?? "");
        this.status = t("Answer copied.");
        this.notify();
        break;
    }
  }

  /** Redraws the panel (also after the language changes). */
  notify(): void {
    this.updateStatusItem();
    this.changed.fire();
  }

  private updateStatusItem(): void {
    const item = this.statusItem;
    if (this.busy) {
      item.text = "$(sync~spin) DevFactory";
      item.tooltip = this.busy.label;
    } else if (this.demo) {
      item.text = `$(beaker) DevFactory ${t("demo")}`;
      item.tooltip = t("Demo mode: no server or Foundry. Everything is an example.");
    } else if (this.who) {
      item.text = "$(hubot) DevFactory";
      item.tooltip = t("Connected to {0} as {1}", this.client?.baseUrl ?? "", this.who.user);
    } else {
      item.text = "$(hubot) DevFactory $(circle-slash)";
      item.tooltip = this.connectionError || t("Not connected or not signed in");
    }
    item.show();
  }

  /** What the webview draws. Only data: no tokens. */
  state(): unknown {
    const active = this.activeFile();
    const editor = this.lastEditor;
    const selectionLines = active && editor && !editor.selection.isEmpty ? `${editor.selection.start.line + 1}–${editor.selection.end.line + 1}` : "";
    const conversation = this.conversation;
    return {
      language: getLanguage(),
      modes: MODES.map(({ id, optional }) => ({ id, label: modeText(id).label, placeholder: modeText(id).placeholder, optional: Boolean(optional) })),
      mode: this.mode,
      connection: {
        server: this.client?.baseUrl ?? this.settings().serverUrl,
        connected: Boolean(this.client),
        demo: this.demo,
        error: this.connectionError,
        auth: this.info?.auth ?? "",
        foundry: Boolean(this.info?.foundry),
        user: this.who?.user ?? "",
        enabled: this.info?.enabled ?? true,
      },
      busy: this.busy?.label ?? "",
      status: this.status,
      error: this.error,
      context: {
        includeActive: this.includeActive,
        active: active ? { path: active.relative, selection: selectionLines } : undefined,
        files: this.contextFiles.map((f) => ({ path: f.relative, secret: mayHoldSecrets(f.relative) })),
      },
      answer: this.answer,
      proposal: conversation && {
        summary: conversation.lastSummary,
        rounds: conversation.history.length,
        changes: conversation.changes.map((c) => ({
          id: c.id, path: c.path, action: c.action, status: c.status, sensitive: c.sensitive, error: c.error ?? "", ...c.counts(),
        })),
      },
      review: this.review && {
        source: this.review.source,
        summary: this.review.summary,
        findings: this.review.findings.map((f, index) => ({ index, ...f })),
      },
      job: this.job,
      jobs: this.jobs,
    };
  }
}

function jobText(job: Job, demo: boolean): string {
  switch (job.status) {
    case "queued":
      return t("Queued…");
    case "running":
      return demo ? t("Working… (simulated)") : t("Working… (the task goes on on the server even if you close VS Code)");
    case "done": {
      const result = job.result?.status;
      return result === "passed" ? t("Finished: all the tests pass.") : result === "tests_failed" ? t("Finished: some tests fail.") : t("Finished: the tests were not run.");
    }
    case "cancelled":
      return t("Cancelled.");
    default:
      return t("Error: {0}", job.error ?? "?");
  }
}

export function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

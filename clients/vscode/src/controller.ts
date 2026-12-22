import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { DemoClient } from "./core/demo";
import { FoundrySession, sessionKey } from "./core/foundrySession";
import { FoundrySignIn } from "./core/foundrySignIn";
import { DiagnosticRequest, diagnosticMessage } from "./codeActions";
import { detectCheckCommand, runCheck } from "./core/check";
import { Problem, checkFailedText, failedCommandText, problemsText, withContext } from "./core/context";
import { COMMIT_PROMPT, DIFF_FILE, PR_PROMPT, branchFiles, cleanAnswer, commitDiff } from "./core/gitText";
import { ChatHistory, toMarkdown } from "./core/history";
import { getLanguage, t } from "./core/i18n";
import type { Job, JobSummary, Selection, ServerInfo, SourceFile, WhoAmI } from "./core/models";
import { PendingChange, ProposalConversation } from "./core/proposal";
import { ApiError, CancelledError, DevFactoryApi, ServerClient } from "./core/serverClient";
import {
  MAX_CONTEXT_CHARS, MAX_FILES, findRoot, gitDiff, isTextFile, mayHoldSecrets, samePath, toRelative,
} from "./core/workspace";
import { ProposalContentProvider, applyChange, openAtLine, readCurrent, showDiff } from "./editorOps";
import { InlinePreviews, Settled } from "./inlinePreview";
import { relatedFiles } from "./related";
import { TerminalWatcher } from "./terminalWatcher";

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
const HISTORY_KEY = "devfactory.history";
const SENT_SECRETS_OK = new Set<string>();
const SKIP_FOLDERS = "**/{node_modules,.git,bin,obj,out,dist,build,target,.vs,.vscode-test,.venv,venv,__pycache__,.idea}/**";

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
  private readonly inline: InlinePreviews;
  private readonly history: ChatHistory;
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

  private conversation: ProposalConversation | undefined;
  private readonly terminal: TerminalWatcher;
  /** Send the last failed terminal command with the next message (until it is sent once). */
  private includeTerminal = true;
  private terminalSentAt = 0;
  private includeRelated = true;
  /** The proposal message in the chat that the current round belongs to, and what its files were before. */
  private proposalEntry: string | undefined;
  private readonly snapshots = new Map<string, Map<string, { path: string; before: string | undefined }>>();
  /** Run the project check as soon as nothing else is running. */
  private checkSoon = false;
  /** A message to show in the panel (after a search). */
  private focusEntry: string | undefined;
  /** Numbers the conversations and their rounds, to know which proposal in the chat is the live one. */
  private conversationNumber = Date.now();
  private round = 0;
  private job: JobView | undefined;
  private jobFollow: AbortController | undefined;
  private jobs: JobSummary[] | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.proposals = new ProposalContentProvider((id) => this.conversation?.changes.find((c) => c.id === id));
    this.history = new ChatHistory(context.workspaceState.get(HISTORY_KEY), (data) => void context.workspaceState.update(HISTORY_KEY, data));
    this.inline = new InlinePreviews((settled) => this.settled(settled), () => this.notify(), () => this.settings().saveAfterApply);
    this.terminal = new TerminalWatcher(() => {
      this.includeTerminal = true;
      this.notify();
    });
    this.includeRelated = vscode.workspace.getConfiguration("devfactory").get<boolean>("includeRelatedFiles", true);
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    this.statusItem.command = "devfactory.openPanel";
    this.lastEditor = vscode.window.activeTextEditor;
    this.disposables.push(
      this.changed,
      this.inline,
      this.terminal,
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
      proposalMode: proposalMode(config.get<string>("proposalMode", "review")),
      sendProblems: config.get<boolean>("sendProblems", true),
      checkCommand: config.get<string>("checkCommand", "").trim(),
      checkAfterApply: config.get<boolean>("checkAfterApply", false),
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
  /** Review every block in the file, accept everything at once, or only the diff. */
  async setProposalMode(mode: string): Promise<void> {
    await vscode.workspace.getConfiguration("devfactory").update("proposalMode", proposalMode(mode), vscode.ConfigurationTarget.Global);
    this.status = proposalMode(mode) === "auto"
      ? t("Changes will be accepted automatically (Ctrl+Z undoes them).")
      : proposalMode(mode) === "review" ? t("You will review every change in the file.") : t("Changes will only be shown as a diff.");
    this.notify();
  }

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

  /** Adds files to the context; `replace` makes them the whole context (the file picker). */
  async addFiles(uris: vscode.Uri[], replace = false): Promise<void> {
    if (replace) {
      this.contextFiles = [];
      this.root = undefined;
    }
    let added = 0;
    for (const uri of uris) {
      if (uri.scheme !== "file") {
        continue;
      }
      const full = uri.fsPath;
      const root = this.rootFor(full);
      if (this.root && !samePath(root, this.root)) {
        this.status = t("{0} is in another repository: it was not added.", path.basename(full));
        continue;
      }
      if (this.contextFiles.some((f) => samePath(f.full, full))) {
        continue;
      }
      const relative = toRelative(root, full);
      if (this.contextFiles.length >= MAX_FILES) {
        this.status = t("At most {0} files in the context.", MAX_FILES);
        break;
      }
      if (!isTextFile(full)) {
        this.status = t("{0} does not look like a text file, or it is too large.", relative);
        continue;
      }
      this.root = root;
      this.contextFiles.push({ full, relative });
      added++;
    }
    if (added && !this.status) {
      this.status = t("{0} file(s) in the context.", this.contextFiles.length);
    }
    this.notify();
  }

  /** The open tabs that are files. */
  private openTabs(): vscode.Uri[] {
    const uris: vscode.Uri[] = [];
    for (const tab of vscode.window.tabGroups.all.flatMap((group) => group.tabs)) {
      if (tab.input instanceof vscode.TabInputText && tab.input.uri.scheme === "file" && !uris.some((u) => u.toString() === (tab.input as vscode.TabInputText).uri.toString())) {
        uris.push(tab.input.uri);
      }
    }
    return uris;
  }

  async addOpenFiles(): Promise<void> {
    await this.addFiles(this.openTabs());
  }

  /** Picks several files at once, from the open tabs and the workspace (what is ticked is the context). */
  async pickFiles(): Promise<void> {
    type Item = vscode.QuickPickItem & { uri?: vscode.Uri };
    const seen = new Set<string>();
    const item = (uri: vscode.Uri, picked: boolean): Item | undefined => {
      const key = uri.fsPath.toLowerCase();
      if (seen.has(key)) {
        return undefined;
      }
      seen.add(key);
      const relative = vscode.workspace.asRelativePath(uri, false);
      const folder = path.dirname(relative);
      return { label: path.basename(uri.fsPath), description: folder === "." ? "" : folder, uri, picked, iconPath: vscode.ThemeIcon.File };
    };
    const section = (label: string, items: Array<Item | undefined>): Item[] => {
      const list = items.filter((i): i is Item => Boolean(i));
      return list.length ? [{ label, kind: vscode.QuickPickItemKind.Separator }, ...list] : [];
    };
    const inContext = this.contextFiles.map((f) => item(vscode.Uri.file(f.full), true));
    const open = this.openTabs().map((uri) => item(uri, false));
    const found = await vscode.workspace.findFiles("**/*", SKIP_FOLDERS, 5000);
    found.sort((a, b) => a.fsPath.localeCompare(b.fsPath));
    const items = [
      ...section(t("In the context"), inContext),
      ...section(t("Open files"), open),
      ...section(t("Workspace"), found.map((uri) => item(uri, false))),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      matchOnDescription: true,
      title: t("Files for DevFactory"),
      placeHolder: t("Type to search; Space ticks a file. What is ticked is sent with your message."),
    });
    if (picked) {
      await this.addFiles(picked.filter((p) => p.uri).map((p) => p.uri!), true);
    }
  }

  removeFile(relative: string): void {
    this.contextFiles = this.contextFiles.filter((f) => f.relative !== relative);
    if (this.contextFiles.length === 0) {
      this.root = undefined;
    }
    this.notify();
  }

  /** The files to send (active file first) and the selection, after asking about possible secrets. */
  private async readContext(related = false): Promise<{ root: string; files: SourceFile[]; selection?: Selection; problems: Problem[] }> {
    const items = [...this.contextFiles];
    const active = this.includeActive ? this.activeFile() : undefined;
    if (active && !items.some((f) => samePath(f.full, active.full))) {
      items.unshift(active);
    }
    if (related && active && this.includeRelated && this.lastEditor && !this.lastEditor.document.isClosed) {
      const root = this.root ?? this.rootFor(active.full);
      for (const relative of await relatedFiles(this.lastEditor, root).catch(() => [])) {
        const full = path.join(root, relative);
        if (!items.some((f) => samePath(f.full, full))) {
          items.push({ full, relative });
        }
      }
    }
    if (items.length === 0) {
      throw new Error(t("Open a file or add some to the context (the + button, or right click → DevFactory)."));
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
    const problems: Problem[] = [];
    if (this.settings().sendProblems) {
      for (const file of files) {
        for (const d of vscode.languages.getDiagnostics(vscode.Uri.file(path.join(root, file.path)))) {
          if (d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning) {
            const code = typeof d.code === "object" ? String(d.code.value) : d.code === undefined ? undefined : String(d.code);
            problems.push({ path: file.path, line: d.range.start.line + 1, severity: d.severity === vscode.DiagnosticSeverity.Error ? "error" : "warning", message: d.message, source: d.source, code });
          }
        }
      }
    }
    return { root, files, selection, problems };
  }

  /** The failed terminal command, while it was not sent yet. */
  private pendingFailure() {
    const failure = this.terminal.recent();
    return failure && failure.time !== this.terminalSentAt ? failure : undefined;
  }

  /** The extra context for a message: problems and the last failed command (sent once). */
  private extras(problems: Problem[]): string[] {
    const extras = [problemsText(problems)];
    const failure = this.pendingFailure();
    if (failure && this.includeTerminal) {
      extras.push(failedCommandText(failure));
      this.terminalSentAt = failure.time;
    }
    return extras;
  }

  /** What the user message shows as attached. */
  private contextNames(): string[] {
    const names = this.contextFiles.map((f) => f.relative);
    const active = this.includeActive ? this.activeFile() : undefined;
    if (active && !names.includes(active.relative)) {
      names.unshift(active.relative);
    }
    return names;
  }

  // --- Running -----------------------------------------------------------------------------------
  setMode(mode: ModeId): void {
    if (MODES.some((m) => m.id === mode) && mode !== this.mode) {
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
        this.history.add({ role: "assistant", kind: "note", text: t("Cancelled.") });
      } else {
        const text = describe(error);
        this.history.add({ role: "assistant", kind: "error", text });
        if (error instanceof ApiError && error.needsSignIn && this.session) {
          this.who = undefined;
          void vscode.window.showWarningMessage(`DevFactory: ${text}`, t("Sign in to Foundry")).then((choice) => {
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
  async run(text: string, attach?: { extra: string; label: string }): Promise<void> {
    const mode = MODES.find((m) => m.id === this.mode)!;
    const input = text.trim();
    if (this.busy) {
      void vscode.window.showInformationMessage(t("DevFactory is already working: wait or press Cancel."));
      return;
    }
    if (!input && !mode.optional) {
      this.error = mode.id === "ask" ? t("Write the question.") : t("Describe what you want.");
      this.notify();
      return;
    }
    const files = ["review", "job"].includes(mode.id) ? [] : this.contextNames();
    if (attach) {
      files.push(attach.label);
    }
    const message = this.history.add({ role: "user", mode: mode.id, text: input || modeText(mode.id).label, files });
    await this.withBusy(modeText(mode.id).working, async (signal) => {
      const client = await this.ensureConnected();
      if (mode.id === "ask" || mode.kind) {
        const context = await this.readContext(true);
        const sentNames = context.files.map((f) => f.path);
        this.history.update(message.id, { files: attach ? [...sentNames, attach.label] : sentNames });
        const extras = [...(attach ? [attach.extra] : []), ...this.extras(context.problems)];
        if (mode.id === "ask") {
          await this.answer(client, withContext(input, extras), context, signal);
        } else {
          await this.propose(client, mode.kind!, input, withContext(input, extras), context, signal);
        }
      } else if (mode.id === "review") {
        await this.reviewChanges(client, input, signal);
      } else {
        await this.startJob(client, input, signal);
      }
    });
    await this.flushCheck();
  }

  /** Answers a question; with a server that streams, the answer appears as it is written. */
  private async answer(client: DevFactoryApi, question: string, context: { files: SourceFile[]; selection?: Selection }, signal: AbortSignal): Promise<void> {
    const request = { question, files: context.files, selection: context.selection };
    if (!this.info?.features?.includes("ask_stream")) {
      const response = await client.ask(request, signal);
      this.history.add({ role: "assistant", kind: "answer", text: response.answer });
      this.status = this.demo ? "" : t("{0} tokens.", response.tokens);
      return;
    }
    const entry = this.history.add({ role: "assistant", kind: "answer", text: "", streaming: true });
    let text = "";
    let scheduled = false;
    try {
      const response = await client.askStream(request, (piece) => {
        text += piece;
        this.history.update(entry.id, { text }, false);
        if (!scheduled) {
          scheduled = true;
          setTimeout(() => {
            scheduled = false;
            this.notify();
          }, 50);
        }
      }, signal);
      this.history.update(entry.id, { text: response.answer || text, streaming: false });
      this.status = this.demo ? "" : t("{0} tokens.", response.tokens);
    } catch (error) {
      if (text) {
        this.history.update(entry.id, { text, streaming: false });
      } else {
        this.history.removeEntry(entry.id);
      }
      throw error;
    }
  }

  private async propose(
    client: DevFactoryApi, kind: string, instruction: string, request: string,
    context: { root: string; files: SourceFile[]; selection?: Selection }, signal: AbortSignal,
  ): Promise<void> {
    await this.inline.withdrawAll(); // a new round replaces what is shown in the files
    const { root, files, selection } = context;
    let conversation = this.conversation;
    if (!conversation || (this.root && !samePath(root, this.root))) {
      conversation = new ProposalConversation(kind, files, selection);
      this.conversationNumber++;
      this.round = 0;
    } else {
      conversation.kind = kind;
      conversation.include(files);
    }
    const proposal = await client.propose(conversation.request(request), signal);
    conversation.accept(instruction, proposal);
    this.conversation = conversation;
    this.root = root;
    this.round++;
    this.proposalEntry = this.history.add({
      role: "assistant",
      kind: "proposal",
      summary: proposal.summary,
      conversation: this.conversationNumber,
      round: this.round,
      files: conversation.changes.map((c) => ({ path: c.path, action: c.action, ...c.counts() })),
    }).id;
    const count = conversation.changes.length;
    if (count === 0) {
      this.status = t("No changes proposed.");
      return;
    }
    const mode = this.settings().proposalMode;
    if (mode === "auto") {
      let applied = 0;
      for (const pending of conversation.changes) {
        if (pending.action !== "delete") {
          await this.apply(pending.id);
        }
        if (pending.status === "applied") {
          applied++;
        }
      }
      const left = conversation.changes.filter((c) => c.status === "pending").length;
      this.status = left
        ? t("Accepted automatically in {0} file(s); {1} left for you (deleted files, or ones you said no to).", applied, left)
        : t("Accepted automatically in {0} file(s). Ctrl+Z undoes it in each file.", applied);
      this.roundDecided();
      return;
    }
    let shown = 0;
    if (mode === "review") {
      for (const pending of conversation.changes) {
        if (await this.inline.show(root, pending, { ask: false, focus: false, reveal: shown === 0 })) {
          shown++;
        }
      }
    }
    this.status = shown
      ? t("The changes are in the file: green is added, red is removed, yellow is changed. Keep or discard each one there (Alt+Y / Alt+N), or everything here.")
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
    this.root = root;
    this.history.add({ role: "assistant", kind: "review", source: t("Your uncommitted changes"), summary: review.summary, findings: review.findings, root });
  }

  async reviewProposal(): Promise<void> {
    const conversation = this.conversation;
    const diff = conversation?.changes.filter((c) => c.status === "pending").map((c) => c.unifiedDiff()).join("") ?? "";
    if (!diff.trim() || !this.root) {
      this.error = t("There are no pending changes to review.");
      this.notify();
      return;
    }
    const root = this.root;
    this.history.add({ role: "user", mode: "review", text: t("Review the proposal"), files: [] });
    await this.withBusy(t("Reviewing the proposal…"), async (signal) => {
      const client = await this.ensureConnected();
      const review = await client.review({ diff, request: "Review this proposed change before it is applied.", files: [] }, signal);
      this.history.add({ role: "assistant", kind: "review", source: t("The proposal, before applying it"), summary: review.summary, findings: review.findings, root });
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
    if (accepted) {
      this.remember(pending.path, original);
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

  /** Keeps what a file was before this round changed it, to undo the round. */
  private remember(relative: string, before: string | undefined): void {
    if (!this.proposalEntry) {
      return;
    }
    let snapshot = this.snapshots.get(this.proposalEntry);
    if (!snapshot) {
      snapshot = new Map();
      this.snapshots.set(this.proposalEntry, snapshot);
    }
    if (!snapshot.has(relative.toLowerCase())) {
      snapshot.set(relative.toLowerCase(), { path: relative, before });
    }
  }

  /** Every change of the round is decided: maybe run the check. */
  private roundDecided(): void {
    const changes = this.conversation?.changes ?? [];
    if (this.settings().checkAfterApply && changes.length && changes.every((c) => c.status !== "pending") && changes.some((c) => c.status === "applied")) {
      this.checkSoon = true;
    }
  }

  private async flushCheck(): Promise<void> {
    if (this.checkSoon && !this.busy) {
      this.checkSoon = false;
      await this.runCheck();
    }
  }

  /** The command that checks the project (setting, or found in the repository). */
  checkCommand(): string | undefined {
    const root = this.root ?? this.activeFile()?.full ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) {
      return undefined;
    }
    return this.settings().checkCommand || detectCheckCommand(this.root ?? this.rootFor(root));
  }

  /** Saves the files this conversation changed, then runs the project's check. */
  async runCheck(): Promise<void> {
    const start = this.root ?? this.activeFile()?.full ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!start) {
      this.error = t("Open a folder or a file of the repository first.");
      this.notify();
      return;
    }
    const root = this.root ?? this.rootFor(start);
    const command = this.checkCommand();
    if (!command) {
      this.error = t("No tests or build found to run: set the command in the setting DevFactory: Check Command.");
      this.notify();
      return;
    }
    const saved: string[] = [];
    for (const change of this.conversation?.changes ?? []) {
      const document = vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, path.join(root, change.path)));
      if (document?.isDirty && change.status === "applied" && (await document.save())) {
        saved.push(change.path);
      }
    }
    this.history.add({ role: "user", mode: "check", text: t("Run the check: {0}", command), files: saved });
    await this.withBusy(t("Running {0}…", command), async (signal) => {
      const result = await runCheck(command, root, signal);
      this.history.add({ role: "assistant", kind: "check", command: result.command, exitCode: result.exitCode, output: result.output });
      this.status = result.exitCode === 0 ? t("{0} passes.", command) : t("{0} fails: press Fix it to send the error to the assistant.", command);
    });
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
    const snapshot = this.snapshots.get(entryId);
    const entry = this.history.find(entryId);
    const root = this.root;
    if (!snapshot?.size || !root || entry?.role !== "assistant" || entry.kind !== "proposal") {
      return;
    }
    const files = [...snapshot.values()];
    if (ask) {
      const undo = t("Undo the round");
      const choice = await vscode.window.showWarningMessage(
        t("Undo this round? {0} file(s) go back to how they were before it.", files.length),
        { modal: true, detail: files.map((f) => f.path).join("\n") },
        undo,
      );
      if (choice !== undo) {
        return;
      }
    }
    await this.guard(async () => {
      if (this.proposalEntry === entryId) {
        await this.inline.withdrawAll();
      }
      const edit = new vscode.WorkspaceEdit();
      for (const file of files) {
        const uri = vscode.Uri.file(path.join(root, file.path));
        const now = await readCurrent(uri);
        if (file.before === undefined) {
          edit.deleteFile(uri, { ignoreIfNotExists: true });
        } else if (now === undefined) {
          edit.createFile(uri, { ignoreIfExists: true });
          edit.insert(uri, new vscode.Position(0, 0), file.before);
        } else {
          const document = await vscode.workspace.openTextDocument(uri);
          edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), file.before);
        }
      }
      if (!(await vscode.workspace.applyEdit(edit))) {
        throw new Error(t("VS Code could not undo the round."));
      }
      this.snapshots.delete(entryId);
      if (this.proposalEntry === entryId) {
        this.conversation = undefined;
        this.round = 0;
        this.proposalEntry = undefined;
      }
      this.history.add({ role: "assistant", kind: "note", text: t("Round undone: {0} file(s) as they were (Ctrl+Z redoes it in each file).", files.length) });
    });
  }

  async showDiff(id: string): Promise<void> {
    const pending = this.change(id);
    if (pending && this.root) {
      await this.guard(() => showDiff(this.root!, pending, this.proposals));
    }
  }

  /** Shows a change inside its file (or goes to it if it is already shown). */
  async showInFile(id: string): Promise<void> {
    const pending = this.change(id);
    if (pending && pending.status === "pending" && this.root) {
      await this.guard(() => this.inline.show(this.root!, pending, { ask: true, focus: true, reveal: true }));
    }
  }

  async apply(id: string): Promise<void> {
    const pending = this.change(id);
    if (!pending || pending.status !== "pending" || !this.root || !this.conversation) {
      return;
    }
    if (this.inline.blocksLeft(pending) !== undefined) {
      await this.guard(() => this.inline.decideChange(pending, true));
      return;
    }
    try {
      const save = this.settings().saveAfterApply;
      const before = await readCurrent(vscode.Uri.file(path.join(this.root, pending.path)));
      if (await applyChange(this.root, pending, save)) {
        this.remember(pending.path, before);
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

  /** Starts a new conversation: what is still shown in the files goes back as it was. */
  async newConversation(): Promise<void> {
    await this.dropLiveConversation();
    this.history.newThread();
    this.notify();
  }

  private async dropLiveConversation(): Promise<void> {
    await this.inline.withdrawAll();
    this.conversation = undefined;
    this.round = 0;
    this.proposalEntry = undefined;
    this.jobs = undefined;
    this.error = "";
    this.status = "";
  }

  async clearHistory(): Promise<void> {
    const clear = t("Clear");
    const choice = await vscode.window.showWarningMessage(t("Delete every DevFactory conversation of this workspace?"), { modal: true }, clear);
    if (choice !== clear) {
      return;
    }
    await this.dropLiveConversation();
    this.history.clear();
    this.snapshots.clear();
    this.notify();
  }

  /** Lists the conversations: open one, rename it or delete it. */
  async pickConversation(): Promise<void> {
    type Item = vscode.QuickPickItem & { id?: string };
    const rename: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("edit"), tooltip: t("Rename") };
    const remove: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("trash"), tooltip: t("Delete") };
    const picker = vscode.window.createQuickPick<Item>();
    picker.title = t("DevFactory conversations");
    picker.placeholder = t("Open a conversation; the buttons rename or delete it");
    picker.matchOnDescription = true;
    const fill = () => {
      picker.items = [
        { label: `$(add) ${t("New conversation")}`, alwaysShow: true },
        ...this.history.list.map((thread) => ({
          id: thread.id,
          label: `${thread.id === this.history.current.id ? "$(comment-discussion) " : ""}${thread.title || t("(empty)")}`,
          description: `${t("{0} message(s)", thread.entries.length)} · ${new Date(thread.updated).toLocaleString(getLanguage())}`,
          buttons: [rename, remove],
        })),
      ];
    };
    fill();
    picker.onDidTriggerItemButton(async ({ item, button }) => {
      if (!item.id) {
        return;
      }
      if (button === rename) {
        picker.hide();
        const thread = this.history.list.find((th) => th.id === item.id);
        const title = await vscode.window.showInputBox({ title: t("Name of the conversation"), value: thread?.title ?? "" });
        if (title !== undefined) {
          this.history.rename(item.id, title);
          this.notify();
        }
      } else {
        if (item.id === this.history.current.id) {
          await this.dropLiveConversation();
        }
        this.history.remove(item.id);
        fill();
        this.notify();
      }
    });
    picker.onDidAccept(async () => {
      const chosen = picker.selectedItems[0];
      picker.hide();
      if (!chosen) {
        return;
      }
      if (!chosen.id) {
        await this.newConversation();
      } else {
        this.history.switchTo(chosen.id);
        this.notify();
      }
    });
    picker.onDidHide(() => picker.dispose());
    picker.show();
  }

  /** Searches every conversation; choosing a result opens it at that message. */
  async searchHistory(): Promise<void> {
    type Item = vscode.QuickPickItem & { thread: string; entry: string };
    const picker = vscode.window.createQuickPick<Item>();
    picker.title = t("Search the DevFactory conversations");
    picker.placeholder = t("Words to look for");
    picker.matchOnDescription = true;
    picker.matchOnDetail = true;
    picker.onDidChangeValue((value) => {
      picker.items = this.history.search(value).map((match) => ({
        label: match.snippet,
        description: match.thread.title || t("(empty)"),
        detail: new Date(match.entry.time).toLocaleString(getLanguage()),
        thread: match.thread.id,
        entry: match.entry.id,
        alwaysShow: true,
      }));
    });
    picker.onDidAccept(async () => {
      const chosen = picker.selectedItems[0];
      picker.hide();
      if (chosen) {
        this.history.switchTo(chosen.thread);
        this.focusEntry = chosen.entry;
        this.notify();
        await vscode.commands.executeCommand("devfactory.openPanel");
      }
    });
    picker.onDidHide(() => picker.dispose());
    picker.show();
  }

  /** Opens the current conversation as a Markdown document. */
  async exportConversation(): Promise<void> {
    const markdown = toMarkdown(this.history.current, { you: t("You"), assistant: "DevFactory", untitled: t("DevFactory conversation") });
    const document = await vscode.workspace.openTextDocument({ language: "markdown", content: markdown });
    await vscode.window.showTextDocument(document, { preview: false });
  }

  // --- Commit messages and pull requests -----------------------------------------------------------
  private repositoryRoot(): string {
    const start = this.activeFile()?.full ?? this.root ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const root = start ? (fs.statSync(start).isDirectory() ? findRoot(path.join(start, "x")) : this.rootFor(start)) : undefined;
    if (!root || !fs.existsSync(path.join(root, ".git"))) {
      throw new Error(t("Open a file of a Git repository first."));
    }
    return root;
  }

  /** Writes the commit message for the staged changes (or all of them) into the Source Control box. */
  async commitMessage(): Promise<void> {
    this.history.add({ role: "user", mode: "commit", text: t("Write the commit message"), files: [] });
    await this.withBusy(t("Writing the commit message…"), async (signal) => {
      const root = this.repositoryRoot();
      const { diff, staged } = await commitDiff(root, signal);
      if (!diff.trim()) {
        throw new Error(t("There are no changes to describe."));
      }
      const client = await this.ensureConnected();
      const message = cleanAnswer((await client.ask({ question: COMMIT_PROMPT, files: [{ path: DIFF_FILE, content: diff }] }, signal)).answer);
      this.history.add({ role: "assistant", kind: "answer", text: `${staged ? t("For the staged changes:") : t("For all the uncommitted changes:")}\n\n\`\`\`\n${message}\n\`\`\`` });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const api = vscode.extensions.getExtension<any>("vscode.git")?.exports?.getAPI?.(1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const repository = api?.repositories?.find((r: any) => samePath(r.rootUri.fsPath, root)) ?? api?.repositories?.[0];
      if (repository) {
        repository.inputBox.value = message;
        this.status = t("The message is in the Source Control box: review it and commit.");
        void vscode.commands.executeCommand("workbench.view.scm");
      } else {
        await vscode.env.clipboard.writeText(message);
        this.status = t("The message is copied to the clipboard.");
      }
    });
  }

  /** Writes the pull request description of the current branch against its base, as a new document. */
  async prDescription(): Promise<void> {
    this.history.add({ role: "user", mode: "pr", text: t("Write the pull request description"), files: [] });
    await this.withBusy(t("Writing the pull request description…"), async (signal) => {
      const root = this.repositoryRoot();
      let branch: Awaited<ReturnType<typeof branchFiles>>;
      try {
        branch = await branchFiles(root, signal);
      } catch (error) {
        throw new Error((error as Error).message === "NO_BASE" ? t("No base branch found (origin's default branch, main or master).") : (error as Error).message);
      }
      if (!branch.files[0].content.trim()) {
        throw new Error(t("This branch has no changes against {0}.", branch.base));
      }
      const client = await this.ensureConnected();
      const description = cleanAnswer((await client.ask({ question: PR_PROMPT, files: branch.files }, signal)).answer);
      this.history.add({ role: "assistant", kind: "answer", text: description });
      const document = await vscode.workspace.openTextDocument({ language: "markdown", content: description + "\n" });
      await vscode.window.showTextDocument(document, { preview: false });
      this.status = t("Description against {0}, in a new document: copy it into the pull request.", branch.base);
    });
  }

  /** The lightbulb: selects the error's lines and asks for a fix (or an explanation). */
  async fixDiagnostic(request: DiagnosticRequest): Promise<void> {
    const document = await vscode.workspace.openTextDocument(request.uri);
    const editor = await vscode.window.showTextDocument(document);
    const end = document.lineAt(Math.min(document.lineCount - 1, request.range.end.line)).range.end;
    editor.selection = new vscode.Selection(new vscode.Position(request.range.start.line, 0), end);
    this.lastEditor = editor;
    this.includeActive = true;
    this.setMode(request.explain ? "ask" : "fix");
    await this.run(diagnosticMessage(request));
  }

  async openFinding(entryId: string, index: number): Promise<void> {
    const entry = this.history.find(entryId);
    if (entry?.role === "assistant" && entry.kind === "review" && entry.findings[index]) {
      const finding = entry.findings[index];
      await this.guard(() => openAtLine(entry.root, finding.path, finding.line));
    }
  }

  // --- Full tasks --------------------------------------------------------------------------------
  private async startJob(client: DevFactoryApi, prompt: string, signal: AbortSignal): Promise<void> {
    const job = await client.createJob({ prompt, languages: this.settings().languages }, signal);
    this.history.add({ role: "assistant", kind: "job", job: job.id, prompt });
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
      case "proposalMode":
        await this.setProposalMode(String(message.value));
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
      case "pickFiles":
        await this.pickFiles();
        break;
      case "addOpenFiles":
        await this.addOpenFiles();
        break;
      case "removeFile":
        this.removeFile(String(message.path));
        break;
      case "includeActive":
        this.includeActive = Boolean(message.value);
        this.notify();
        break;
      case "openFile":
        if (this.root) {
          await this.guard(() => openAtLine(this.root!, String(message.path), 1));
        }
        break;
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
      case "clearHistory":
        await this.clearHistory();
        break;
      case "finding":
        await this.openFinding(id, Number(message.index));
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
        if (!this.history.all.some((e) => e.role === "assistant" && e.kind === "job" && e.job === id)) {
          this.history.add({ role: "assistant", kind: "job", job: id, prompt: String(message.prompt ?? "") });
        }
        void this.followJob(id);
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
        this.includeTerminal = Boolean(message.value);
        this.notify();
        break;
      case "includeRelated":
        this.includeRelated = Boolean(message.value);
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
        if (entry?.role === "assistant" && entry.kind === "answer") {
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

  private takeFocus(): string | undefined {
    const focus = this.focusEntry;
    this.focusEntry = undefined;
    return focus;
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
      proposalMode: this.settings().proposalMode,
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
      thread: { title: this.history.current.title, count: this.history.list.length },
      focus: this.takeFocus(),
      failure: (() => {
        const failure = this.pendingFailure();
        return failure ? { command: failure.command, exitCode: failure.exitCode, include: this.includeTerminal } : undefined;
      })(),
      related: this.includeRelated,
      check: this.checkCommand() ?? "",
      history: this.history.all.map((entry) => {
        if (entry.role === "assistant" && entry.kind === "proposal") {
          const live = Boolean(conversation) && entry.conversation === this.conversationNumber && entry.round === this.round;
          return { ...entry, live, undo: Boolean(this.snapshots.get(entry.id)?.size) };
        }
        if (entry.role === "assistant" && entry.kind === "job") {
          return { ...entry, live: this.job?.id === entry.job };
        }
        return entry;
      }),
      proposal: conversation && {
        changes: conversation.changes.map((c) => ({
          id: c.id, path: c.path, action: c.action, status: c.status, sensitive: c.sensitive, error: c.error ?? "",
          blocks: this.inline.blocksLeft(c) ?? null, ...c.counts(),
        })),
      },
      job: this.job,
      jobs: this.jobs,
    };
  }
}

export type ProposalMode = "review" | "auto" | "diff";

function proposalMode(value: string | undefined): ProposalMode {
  return value === "auto" || value === "diff" ? value : "review";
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

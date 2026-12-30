// What goes with a message: the open file and its selection, the files added to the context, related files,
// the problems VS Code reports and the last command that failed in the terminal.
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { conflictsIn } from "./core/conflicts";
import { Problem, changesText, failedCommandText, problemsText, terminalText } from "./core/context";
import { t } from "./core/i18n";
import type { Selection, SourceFile } from "./core/models";
import { MAX_CONTEXT_CHARS, MAX_FILES, findRoot, gitDiff, isTextFile, mayHoldSecrets, samePath, toFull, toRelative } from "./core/workspace";
import { readCurrent, readProject } from "./editorOps";
import { Host, settings } from "./host";
import { relatedFiles } from "./related";
import { TerminalWatcher } from "./terminalWatcher";

export const SKIP_FOLDERS = "**/{node_modules,.git,bin,obj,out,dist,build,target,.vs,.vscode-test,.venv,venv,__pycache__,.idea}/**";
/** The cursor moves often: what it says is looked at once it stops. */
const MOVED_MS = 150;
const SENT_SECRETS_OK = new Set<string>();

export interface ContextFile {
  full: string;
  relative: string;
  root: string;
}

export interface ReadContext {
  root: string;
  /** The open file, if it is sent (relative). */
  active?: string;
  files: SourceFile[];
  selection?: Selection;
  problems: Problem[];
}

/** One suggestion for an @mention: a file, a folder, a symbol (its file is what is added) or one of `Special`. */
export interface Mention {
  kind: "file" | "folder" | "symbol" | "special";
  label: string;
  detail: string;
  /** The file or folder, absolute. */
  full?: string;
  line?: number;
}

/** What a message can bring by naming it: "@changes". It is read when the message is sent. */
type Special = "changes" | "terminal" | "errors";

/** Their names, in the panel's language and in English. */
function specials(): Array<{ id: Special; label: string; detail: string }> {
  return [
    { id: "changes", label: t("changes"), detail: t("What you have not committed yet") },
    { id: "terminal", label: t("terminal"), detail: t("The last command of the terminal and its output") },
    { id: "errors", label: t("errors"), detail: t("The errors and warnings of the whole project") },
  ];
}

function namedIn(text: string): Special[] {
  const words = new Set([...text.matchAll(/(?:^|\s)@([\p{L}]+)(?![\p{L}\p{N}_./\\-])/gu)].map((m) => m[1].toLowerCase()));
  return specials().filter(({ id, label }) => words.has(id) || words.has(label.toLowerCase())).map(({ id }) => id);
}

/** How much the next message would send, before related files. */
export interface ContextSize {
  chars: number;
  files: number;
  limit: number;
}

export class ContextFiles implements vscode.Disposable {
  files: ContextFile[] = [];
  includeActive = true;
  includeRelated: boolean;
  /** Send the last failed terminal command with the next message (until it is sent once). */
  includeTerminal = true;
  lastEditor: vscode.TextEditor | undefined;
  readonly terminal: TerminalWatcher;
  private terminalSentAt = 0;
  private moving: NodeJS.Timeout | undefined;
  private lastView = "";
  private workspaceFiles: vscode.Uri[] | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly host: Host, private readonly commandFailed: () => void) {
    this.includeRelated = vscode.workspace.getConfiguration("devfactory").get<boolean>("includeRelatedFiles", true);
    this.lastEditor = vscode.window.activeTextEditor;
    this.terminal = new TerminalWatcher(() => {
      this.includeTerminal = true;
      host.notify();
      this.commandFailed();
    });
    const forget = () => (this.workspaceFiles = undefined);
    const watcher = vscode.workspace.createFileSystemWatcher("**/*", false, true, false);
    this.disposables.push(
      this.terminal,
      watcher,
      watcher.onDidCreate(forget),
      watcher.onDidDelete(forget),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && editor.document.uri.scheme === "file") {
          this.lastEditor = editor;
          host.notify();
        }
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.textEditor === this.lastEditor) {
          clearTimeout(this.moving);
          this.moving = setTimeout(() => this.moved(), MOVED_MS);
        }
      }),
    );
  }

  /** The cursor has stopped somewhere else: the panel is drawn again only if it shows something else. */
  private moved(): void {
    const view = JSON.stringify(this.view());
    if (view !== this.lastView) {
      this.lastView = view;
      this.host.notify();
    }
  }

  dispose(): void {
    clearTimeout(this.moving);
    this.disposables.forEach((d) => d.dispose());
  }

  activeFile(): ContextFile | undefined {
    const editor = this.lastEditor;
    if (!editor || editor.document.uri.scheme !== "file" || editor.document.isClosed) {
      return undefined;
    }
    const full = editor.document.uri.fsPath;
    const root = this.rootFor(full);
    return { full, relative: toRelative(root, full), root };
  }

  /** The repository the next message is about: the open file's, else the one of the added files. */
  get root(): string | undefined {
    return (this.includeActive ? this.activeFile()?.root : undefined) ?? this.files[0]?.root;
  }

  /** The files to send, the open one first. Added files of another repository are left out. */
  private items(): ContextFile[] {
    const active = this.includeActive ? this.activeFile() : undefined;
    const root = active?.root ?? this.files[0]?.root;
    const added = this.files.filter((f) => samePath(f.root, root!) && !(active && samePath(f.full, active.full)));
    return active ? [active, ...added] : added;
  }

  rootFor(full: string): string {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(full));
    return findRoot(full, folder?.uri.fsPath);
  }

  /** The repository of the conversation, else of the open file, else the first folder. */
  startPath(): string | undefined {
    return this.root ?? this.activeFile()?.full ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  /** The repository that is being worked on, if any. */
  get anyRoot(): string | undefined {
    const start = this.startPath();
    return this.root ?? (start && this.rootFor(start));
  }

  /** Adds files to the context; `replace` makes them the whole context (the file picker). */
  async addFiles(uris: vscode.Uri[], replace = false): Promise<void> {
    if (replace) {
      this.files = [];
    }
    let added = 0;
    let status = "";
    for (const uri of await this.withFolders(uris)) {
      if (uri.scheme !== "file") {
        continue;
      }
      const full = uri.fsPath;
      if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        continue; // what is not a file (a dropped link or text)
      }
      const root = this.rootFor(full);
      const current = this.root;
      if (current && !samePath(root, current)) {
        status = t("{0} is in another repository: it was not added.", path.basename(full));
        continue;
      }
      if (this.files.some((f) => samePath(f.full, full))) {
        continue;
      }
      const relative = toRelative(root, full);
      if (this.files.length >= MAX_FILES) {
        status = t("At most {0} files in the context.", MAX_FILES);
        break;
      }
      if (!isTextFile(full)) {
        status = t("{0} does not look like a text file, or it is too large.", relative);
        continue;
      }
      this.files.push({ full, relative, root });
      added++;
    }
    if (added && !status) {
      status = t("{0} file(s) in the context.", this.files.length);
    }
    if (status) {
      this.host.say(status);
    }
    this.host.notify();
  }

  /** With the files of the folders, instead of the folders. */
  private async withFolders(uris: vscode.Uri[]): Promise<vscode.Uri[]> {
    const isFolder = (uri: vscode.Uri) => uri.scheme === "file" && fs.statSync(uri.fsPath, { throwIfNoEntry: false })?.isDirectory();
    if (!uris.some(isFolder)) {
      return uris;
    }
    const all = await this.listWorkspace();
    return uris.flatMap((uri) => (isFolder(uri) ? all.filter((f) => f.fsPath.toLowerCase().startsWith(uri.fsPath.replace(/[\\/]*$/, path.sep).toLowerCase()) && isTextFile(f.fsPath)) : [uri]));
  }

  /** The open tabs that are files. */
  openTabs(): vscode.Uri[] {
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

  private async listWorkspace(): Promise<vscode.Uri[]> {
    if (!this.workspaceFiles) {
      const found = await vscode.workspace.findFiles("**/*", SKIP_FOLDERS, 5000);
      found.sort((a, b) => a.fsPath.localeCompare(b.fsPath));
      this.workspaceFiles = found;
    }
    return this.workspaceFiles;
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
    const inContext = this.files.map((f) => item(vscode.Uri.file(f.full), true));
    const open = this.openTabs().map((uri) => item(uri, false));
    const found = await this.listWorkspace();
    const items = [
      ...section(t("In the context"), inContext),
      ...section(t("Open files"), open),
      ...section(t("Workspace"), found.map((uri) => item(uri, false))),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      matchOnDescription: true,
      title: t("Files for Patogramer"),
      placeHolder: t("Type to search; Space ticks a file. What is ticked is sent with your message."),
    });
    if (picked) {
      await this.addFiles(picked.filter((p) => p.uri).map((p) => p.uri!), true);
    }
  }

  removeFile(relative: string): void {
    this.files = this.files.filter((f) => f.relative !== relative);
    this.host.notify();
  }

  /** The folders whose path has this text, the shortest first. */
  private folders(files: vscode.Uri[], query: string, max: number): Mention[] {
    const found = new Map<string, string>();
    for (const uri of files) {
      let relative = path.posix.dirname(vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/"));
      let full = path.dirname(uri.fsPath);
      while (relative !== "." && relative !== "/" && !path.isAbsolute(relative) && !found.has(relative)) {
        found.set(relative, full);
        relative = path.posix.dirname(relative);
        full = path.dirname(full);
      }
    }
    return [...found].filter(([relative]) => `${relative.toLowerCase()}/`.includes(query)).sort(([a], [b]) => a.length - b.length).slice(0, max)
      .map(([relative, full]) => ({ kind: "folder", label: `${relative}/`, detail: t("folder"), full }));
  }

  /** What matches what follows an @ in the message box: changes, terminal and errors, files, folders and symbols. */
  async suggest(query: string, max = 8): Promise<Mention[]> {
    const q = query.toLowerCase();
    const files = await this.listWorkspace();
    const first = specials().filter(({ id, label }) => id.startsWith(q) || label.toLowerCase().startsWith(q)).map<Mention>(({ label, detail }) => ({ kind: "special", label, detail }));
    const folders = q ? this.folders(files, q, 3) : [];
    const rank = (name: string) => (name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3);
    const fileMatches = files
      .map((uri) => ({ uri, name: path.basename(uri.fsPath).toLowerCase() }))
      .filter((f) => !q || rank(f.name) < 3)
      .sort((a, b) => rank(a.name) - rank(b.name) || a.name.length - b.name.length)
      .slice(0, max)
      .map<Mention>(({ uri }) => ({ kind: "file", label: path.basename(uri.fsPath), detail: path.dirname(vscode.workspace.asRelativePath(uri, false)).replace(/^\.$/, ""), full: uri.fsPath }));
    const found = [...first, ...fileMatches.slice(0, max - folders.length), ...folders];
    if (q.length < 2 || found.length >= max) {
      return found;
    }
    const symbols = await Promise.race([
      vscode.commands.executeCommand<vscode.SymbolInformation[]>("vscode.executeWorkspaceSymbolProvider", query).then((s) => s ?? [], () => []),
      new Promise<vscode.SymbolInformation[]>((resolve) => setTimeout(() => resolve([]), 800)),
    ]);
    const symbolMatches = symbols
      .filter((s) => s.location.uri.scheme === "file" && !/[\\/](node_modules|\.git)[\\/]/.test(s.location.uri.fsPath))
      .slice(0, max - found.length)
      .map<Mention>((s) => ({
        kind: "symbol",
        label: s.name,
        detail: `${vscode.workspace.asRelativePath(s.location.uri, false)}:${s.location.range.start.line + 1}`,
        full: s.location.uri.fsPath,
        line: s.location.range.start.line + 1,
      }));
    return [...found, ...symbolMatches];
  }

  /** The characters the next message would send (open documents as they are now; others by their size). */
  size(): ContextSize {
    const items = this.items();
    let chars = 0;
    for (const item of items.slice(0, MAX_FILES)) {
      const open = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "file" && samePath(d.uri.fsPath, item.full));
      if (open) {
        chars += open.getText().length;
      } else {
        try {
          chars += fs.statSync(item.full).size;
        } catch {
          // gone: it will not be sent
        }
      }
    }
    return { chars, files: items.length, limit: MAX_CONTEXT_CHARS };
  }

  /**
   * The files to send (active file first) and the selection, after asking about possible secrets. With
   * `noneIsFine` (a question, or the model looks for them) there may be no file at all; with `noProjectIsFine`, no
   * project either: `root` is then empty. With `about`, only those files, whatever is open.
   */
  async read(related: boolean, demo: boolean, noneIsFine = false, about?: { root: string; files: string[] }, noProjectIsFine = false): Promise<ReadContext> {
    const editor = this.lastEditor; // the developer may open another file while this is being read
    const active = this.includeActive && !about ? this.activeFile() : undefined;
    const items = about ? about.files.map((relative) => ({ full: toFull(about.root, relative), relative, root: about.root })) : this.items();
    if (related && active && this.includeRelated && editor) {
      const root = active.root;
      for (const relative of await relatedFiles(editor, root).catch(() => [])) {
        const full = path.join(root, relative);
        if (!items.some((f) => samePath(f.full, full))) {
          items.push({ full, relative, root });
        }
      }
    }
    const start = this.startPath();
    if (items.length === 0 && noneIsFine && (start || noProjectIsFine)) {
      return { root: start ? this.rootFor(start) : "", files: [], problems: [] };
    }
    if (items.length === 0) {
      throw new Error(t("Open a file or add some to the context (the + button, or right click → Patogramer)."));
    }
    const root = items[0].root;
    const files: SourceFile[] = [];
    let total = 0;
    for (const item of items.slice(0, MAX_FILES)) {
      if (!demo && mayHoldSecrets(item.relative) && !SENT_SECRETS_OK.has(item.full)) {
        const send = t("Send anyway");
        const choice = await vscode.window.showWarningMessage(
          t("{0} may hold secrets.", item.relative),
          { modal: true, detail: t("Its content would be sent to the DevFactory server and to its model.") },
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
    const activeSent = Boolean(active && files.some((f) => f.path === active.relative));
    if (active && activeSent && editor && !editor.selection.isEmpty) {
      const { start, end } = editor.selection;
      const endLine = end.character === 0 && end.line > start.line ? end.line : end.line + 1;
      selection = { path: active.relative, text: editor.document.getText(editor.selection), start_line: start.line + 1, end_line: endLine };
    }
    const problems = settings().sendProblems ? files.flatMap((f) => problemsOf(f.path, vscode.languages.getDiagnostics(vscode.Uri.file(path.join(root, f.path))))) : [];
    return { root, active: activeSent ? active!.relative : undefined, files, selection, problems };
  }

  /** The same files as they are now (after taking a proposal out of them); those that are gone are left out. */
  async reread(root: string, files: SourceFile[]): Promise<SourceFile[]> {
    const now = await Promise.all(files.map(async (f) => ({ path: f.path, content: await readProject(vscode.Uri.file(path.join(root, f.path))) })));
    return now.filter((f): f is SourceFile => f.content !== undefined);
  }

  /** The failed terminal command, while it was not sent yet. */
  pendingFailure() {
    const failure = this.terminal.recent();
    return failure && failure.time !== this.terminalSentAt ? failure : undefined;
  }

  /** The failed command, to ask about it or to forget it: it does not go with the next message. */
  takeFailure() {
    const failure = this.pendingFailure();
    this.terminalSentAt = failure?.time ?? this.terminalSentAt;
    return failure;
  }

  /** The extra context for a message: problems and the last failed command (sent once). */
  extras(problems: Problem[]): string[] {
    const extras = [problemsText(problems)];
    const failure = this.pendingFailure();
    if (failure && this.includeTerminal) {
      extras.push(failedCommandText(failure));
      this.terminalSentAt = failure.time;
    }
    return extras;
  }

  /** What the message brings by naming it: @changes, @terminal and @errors. */
  async named(text: string, root: string, signal: AbortSignal): Promise<string[]> {
    return Promise.all(namedIn(text).map(async (id) => {
      if (!root && id !== "terminal") {
        return "The developer has no project open.";
      }
      switch (id) {
        case "changes":
          return gitDiff(root, Infinity, signal).then(changesText, (error: Error) => {
            signal.throwIfAborted();
            return `The changes not committed yet could not be read: ${error.message}`; // no commits, or not a repository
          });
        case "terminal":
          return this.terminal.latest ? terminalText(this.terminal.latest) : "Nothing is known of the developer's terminal: no command has ended there since the editor was opened.";
        case "errors":
          return problemsText(projectProblems(root), "in the project") || "The IDE shows no errors or warnings.";
      }
    }));
  }

  /** The message brings something of its own, so it needs no file. */
  namesSomething(text: string): boolean {
    return namedIn(text).length > 0;
  }

  /** What the user message shows as attached. */
  names(): string[] {
    return this.items().map((f) => f.relative);
  }

  /** The panel's view of the context. */
  view() {
    const active = this.activeFile();
    const editor = this.lastEditor;
    const selectionLines = active && editor && !editor.selection.isEmpty ? `${editor.selection.start.line + 1}–${editor.selection.end.line + 1}` : "";
    const failure = this.pendingFailure();
    const sent = this.items();
    return {
      context: {
        includeActive: this.includeActive,
        active: active ? { path: active.relative, selection: selectionLines, conflicts: conflictsIn(editor!.document.getText()).length } : undefined,
        files: this.files.map((f) => ({
          path: f.relative,
          secret: mayHoldSecrets(f.relative),
          /** Of another repository than the open file: not sent while that one is open. */
          other: !sent.some((s) => samePath(s.full, f.full)),
        })),
        size: this.size(),
      },
      failure: failure ? { command: failure.command, exitCode: failure.exitCode, include: this.includeTerminal, help: settings().failureHelp !== "off" } : undefined,
      related: this.includeRelated,
    };
  }
}

/** The errors and warnings of a file. */
function problemsOf(relative: string, diagnostics: readonly vscode.Diagnostic[]): Problem[] {
  return diagnostics.filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning).map((d) => ({
    path: relative, line: d.range.start.line + 1, severity: d.severity === vscode.DiagnosticSeverity.Error ? "error" : "warning", message: d.message, source: d.source,
    code: typeof d.code === "object" ? String(d.code.value) : d.code === undefined ? undefined : String(d.code),
  }));
}

/** Those of the whole project, the errors first. */
function projectProblems(root: string): Problem[] {
  const all = vscode.languages.getDiagnostics().flatMap(([uri, diagnostics]) => {
    try {
      return uri.scheme === "file" ? problemsOf(toRelative(root, uri.fsPath), diagnostics) : [];
    } catch {
      return []; // of another folder
    }
  });
  return all.sort((a, b) => a.severity.localeCompare(b.severity));
}

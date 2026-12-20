import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { FoundrySession, sessionKey } from "./core/foundrySession";
import { FoundrySignIn } from "./core/foundrySignIn";
import type { Job, JobSummary, Review, Selection, ServerInfo, SourceFile, WhoAmI } from "./core/models";
import { PendingChange, ProposalConversation } from "./core/proposal";
import { ApiError, CancelledError, ServerClient } from "./core/serverClient";
import {
  MAX_CONTEXT_CHARS, MAX_FILES, findRoot, gitDiff, isTextFile, mayHoldSecrets, samePath, toRelative,
} from "./core/workspace";
import { ProposalContentProvider, applyChange, openAtLine, readCurrent, showDiff } from "./editorOps";

export type ModeId = "ask" | "edit" | "tests" | "fix" | "refactor" | "document" | "review" | "job";

interface Mode {
  id: ModeId;
  label: string;
  kind?: string;
  placeholder: string;
  /** Can be sent with an empty text box. */
  optional?: boolean;
}

export const MODES: Mode[] = [
  { id: "ask", label: "Preguntar", placeholder: "¿Qué quieres saber de este código?" },
  { id: "edit", label: "Editar", kind: "edit", placeholder: "Describe el cambio que quieres…" },
  { id: "tests", label: "Tests", kind: "tests", placeholder: "(Opcional) qué casos probar…", optional: true },
  { id: "fix", label: "Corregir", kind: "fix", placeholder: "Describe el error o pega el mensaje…" },
  { id: "refactor", label: "Refactorizar", kind: "refactor", placeholder: "(Opcional) qué mejorar…", optional: true },
  { id: "document", label: "Documentar", kind: "document", placeholder: "(Opcional) qué documentar…", optional: true },
  { id: "review", label: "Revisar cambios", placeholder: "(Opcional) en qué fijarse…", optional: true },
  { id: "job", label: "Tarea completa", placeholder: "Describe la tarea completa (se hace en el servidor)…" },
];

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

  private client: ServerClient | undefined;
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
        if (event.affectsConfiguration("devfactory.serverUrl")) {
          this.disconnect();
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
      remember: config.get<boolean>("rememberSignIn", true),
      languages: config.get<string>("languages", "en").split(/[\s,;]+/).filter(Boolean),
      saveAfterApply: config.get<boolean>("saveAfterApply", false),
    };
  }

  private disconnect(): void {
    this.client = undefined;
    this.info = undefined;
    this.who = undefined;
    this.session = undefined;
    this.signInHelper = undefined;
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

  /** Reads the server's settings and who we are. `quiet` keeps errors in the panel only. */
  async connect(quiet = false): Promise<boolean> {
    const settings = this.settings();
    this.connectionError = "";
    try {
      this.disconnect();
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
        void vscode.window.showErrorMessage(`DevFactory: ${this.connectionError}`);
      }
      return false;
    } finally {
      this.notify();
    }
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

  private async ensureConnected(): Promise<ServerClient> {
    if (!this.client && !(await this.connect())) {
      throw new Error(this.connectionError || "No hay conexión con el servidor.");
    }
    return this.client!;
  }

  async signIn(): Promise<void> {
    await this.ensureConnected();
    if (!this.session || !this.signInHelper) {
      void vscode.window.showInformationMessage("Este servidor no usa el inicio de sesión de Foundry: usa el token de la API (DevFactory: Guardar el token de la API).");
      return;
    }
    const session = this.session;
    const helper = this.signInHelper;
    await this.withBusy("Esperando al inicio de sesión en el navegador…", async (signal) => {
      await session.signIn(helper, (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)), signal);
      await this.refreshWho();
      this.status = this.who ? `Sesión iniciada como ${this.who.user}.` : "Sesión iniciada.";
    });
  }

  async signOut(): Promise<void> {
    await this.session?.signOut();
    this.who = undefined;
    this.status = "Sesión de Foundry cerrada.";
    this.notify();
  }

  async setApiToken(): Promise<void> {
    const token = await vscode.window.showInputBox({
      title: "Token de la API de DevFactory",
      prompt: "Solo para servidores en modo service o mixed. Se guarda en el almacén seguro del sistema. Vacío para borrarlo.",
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
        openLabel: "Añadir al contexto",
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
        this.status = `${path.basename(full)} es de otro repositorio: se ha empezado un contexto nuevo.`;
      }
      this.root = root;
      const relative = toRelative(root, full);
      if (this.contextFiles.some((f) => samePath(f.full, full))) {
        continue;
      }
      if (this.contextFiles.length >= MAX_FILES) {
        this.status = `Como mucho ${MAX_FILES} archivos en el contexto.`;
        break;
      }
      if (!isTextFile(full)) {
        this.status = `${relative} no parece un archivo de texto o es demasiado grande.`;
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
      throw new Error("Abre un archivo o añade alguno al contexto (botón «Añadir archivos…» o clic derecho → DevFactory).");
    }
    const root = this.root ?? this.rootFor(items[0].full);
    const files: SourceFile[] = [];
    let total = 0;
    for (const item of items.slice(0, MAX_FILES)) {
      if (mayHoldSecrets(item.relative) && !SENT_SECRETS_OK.has(item.full)) {
        const send = "Enviar igualmente";
        const choice = await vscode.window.showWarningMessage(
          `${item.relative} puede contener secretos.`,
          { modal: true, detail: "Su contenido se enviaría al servidor de DevFactory y al modelo de Foundry." },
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
      throw new Error("No queda ningún archivo que enviar.");
    }
    if (total > MAX_CONTEXT_CHARS) {
      throw new Error(`El contexto tiene ${total} caracteres y el límite es ${MAX_CONTEXT_CHARS}: quita algún archivo.`);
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
      void vscode.window.showInformationMessage("DevFactory ya está trabajando: espera o pulsa Cancelar.");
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
        this.status = "Cancelado.";
      } else {
        this.error = describe(error);
        if (error instanceof ApiError && error.needsSignIn && this.session) {
          this.who = undefined;
          void vscode.window.showWarningMessage(`DevFactory: ${this.error}`, "Iniciar sesión en Foundry").then((choice) => {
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
      this.error = mode.id === "ask" ? "Escribe la pregunta." : "Describe lo que quieres.";
      this.notify();
      return;
    }
    const labels: Record<ModeId, string> = {
      ask: "Pensando la respuesta…", edit: "Preparando la propuesta…", tests: "Escribiendo los tests…", fix: "Buscando la corrección…",
      refactor: "Preparando la refactorización…", document: "Escribiendo la documentación…", review: "Revisando los cambios…", job: "Enviando la tarea…",
    };
    await this.withBusy(labels[mode.id], async (signal) => {
      const client = await this.ensureConnected();
      if (mode.id === "ask") {
        const { files, selection } = await this.readContext();
        const response = await client.ask({ question: input, files, selection }, signal);
        this.clearResults();
        this.answer = { question: input, text: response.answer };
        this.status = `${response.tokens} tokens.`;
      } else if (mode.kind) {
        await this.propose(client, mode.kind, input, signal);
      } else if (mode.id === "review") {
        await this.reviewChanges(client, input, signal);
      } else {
        await this.startJob(client, input, signal);
      }
    });
  }

  private async propose(client: ServerClient, kind: string, instruction: string, signal: AbortSignal): Promise<void> {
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
      ? `No hay cambios propuestos (${proposal.tokens} tokens).`
      : `${count} archivo(s) con cambios (${proposal.tokens} tokens). Revisa el diff y aplica lo que quieras; escribe otra instrucción para refinarla.`;
  }

  private async reviewChanges(client: ServerClient, request: string, signal: AbortSignal): Promise<void> {
    const start = this.root ?? this.activeFile()?.full ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!start) {
      throw new Error("Abre una carpeta o un archivo del repositorio para saber qué revisar.");
    }
    const root = this.root ?? this.rootFor(start);
    if (!fs.existsSync(path.join(root, ".git"))) {
      throw new Error(`${root} no es un repositorio de Git.`);
    }
    const diff = await gitDiff(root, MAX_CONTEXT_CHARS, signal);
    if (!diff.trim()) {
      throw new Error("No hay cambios sin confirmar en el repositorio.");
    }
    const review = await client.review({ diff, request, files: [] }, signal);
    this.clearResults();
    this.root = root;
    this.review = { ...review, source: "Tus cambios sin confirmar" };
    this.status = `${review.findings.length} hallazgo(s) (${review.tokens} tokens).`;
  }

  async reviewProposal(): Promise<void> {
    const conversation = this.conversation;
    const diff = conversation?.changes.filter((c) => c.status === "pending").map((c) => c.unifiedDiff()).join("") ?? "";
    if (!diff.trim()) {
      this.error = "No hay cambios pendientes que revisar.";
      this.notify();
      return;
    }
    await this.withBusy("Revisando la propuesta…", async (signal) => {
      const client = await this.ensureConnected();
      const review = await client.review({ diff, request: "Review this proposed change before it is applied.", files: [] }, signal);
      this.review = { ...review, source: "La propuesta, antes de aplicarla" };
      this.status = `${review.findings.length} hallazgo(s) en la propuesta (${review.tokens} tokens).`;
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
      if (await applyChange(this.root, pending, this.settings().saveAfterApply)) {
        this.conversation.markApplied(pending);
        this.status = this.settings().saveAfterApply ? `Aplicado y guardado: ${pending.path}.` : `Aplicado: ${pending.path}. Guarda con Ctrl+S (Ctrl+Z lo deshace).`;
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
  private async startJob(client: ServerClient, prompt: string, signal: AbortSignal): Promise<void> {
    const job = await client.createJob({ prompt, languages: this.settings().languages }, signal);
    this.clearResults();
    void this.followJob(job.id);
  }

  async followJob(id: string): Promise<void> {
    const client = await this.ensureConnected();
    this.jobFollow?.abort();
    const follow = new AbortController();
    this.jobFollow = follow;
    this.job = { id, status: "queued", text: "En cola…", progress: [], finished: false };
    this.notify();
    while (!follow.signal.aborted) {
      let job: Job;
      try {
        job = await client.getJob(id, follow.signal);
      } catch (error) {
        if (!follow.signal.aborted && this.job?.id === id) {
          this.job.text = `No se puede consultar la tarea: ${describe(error)}`;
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
      this.job.text = jobText(job);
      this.job.finished = ["done", "error", "cancelled"].includes(job.status);
      this.notify();
      if (this.job.finished) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }

  async cancelJob(): Promise<void> {
    const job = this.job;
    if (job && !job.finished) {
      await this.guard(async () => {
        await (await this.ensureConnected()).cancelJob(job.id);
        job.text = "Cancelando…";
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
      saveLabel: "Guardar el resultado",
    });
    if (!target) {
      return;
    }
    await this.withBusy("Descargando el resultado…", async (signal) => {
      const bytes = await (await this.ensureConnected()).downloadArtifacts(job.id, signal);
      await vscode.workspace.fs.writeFile(target, bytes);
      this.status = `Guardado en ${target.fsPath}.`;
      void vscode.window.showInformationMessage(`Resultado de la tarea guardado en ${target.fsPath}.`, "Mostrar en la carpeta").then((choice) => {
        if (choice) {
          void vscode.commands.executeCommand("revealFileInOS", target);
        }
      });
    });
  }

  async listJobs(): Promise<void> {
    await this.withBusy("Cargando tus tareas…", async (signal) => {
      const { jobs } = await (await this.ensureConnected()).listJobs(signal);
      this.jobs = jobs.slice(0, 15);
      this.status = jobs.length ? "" : "No tienes tareas en el servidor.";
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
        this.status = "Conversación nueva.";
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
        this.status = "Respuesta copiada.";
        this.notify();
        break;
    }
  }

  private notify(): void {
    this.updateStatusItem();
    this.changed.fire();
  }

  private updateStatusItem(): void {
    const item = this.statusItem;
    if (this.busy) {
      item.text = "$(sync~spin) DevFactory";
      item.tooltip = this.busy.label;
    } else if (this.who) {
      item.text = "$(hubot) DevFactory";
      item.tooltip = `Conectado a ${this.client?.baseUrl} como ${this.who.user}`;
    } else {
      item.text = "$(hubot) DevFactory $(circle-slash)";
      item.tooltip = this.connectionError || "Sin conexión o sin iniciar sesión";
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
      modes: MODES.map(({ id, label, placeholder, optional }) => ({ id, label, placeholder, optional: Boolean(optional) })),
      mode: this.mode,
      connection: {
        server: this.client?.baseUrl ?? this.settings().serverUrl,
        connected: Boolean(this.client),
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

function jobText(job: Job): string {
  switch (job.status) {
    case "queued":
      return "En cola…";
    case "running":
      return "Trabajando… (la tarea sigue en el servidor aunque cierres VS Code)";
    case "done": {
      const result = job.result?.status;
      const tests = result === "passed" ? "todas las pruebas pasan" : result === "tests_failed" ? "hay pruebas que fallan" : "pruebas no ejecutadas";
      return `Terminada: ${tests}.`;
    }
    case "cancelled":
      return "Cancelada.";
    default:
      return `Error: ${job.error ?? "desconocido"}`;
  }
}

export function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

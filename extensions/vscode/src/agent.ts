// The agent mode inside VS Code: it gives the model a copy of the project and the tools to work in it, asks the
// developer for permission, and returns what changed. The controller shows it as any other proposal.
import * as path from "node:path";
import * as vscode from "vscode";
import type { ReadContext } from "./contextFiles";
import { detectCheckCommand } from "./core/check";
import { AgentTools, applyTextEdits } from "./core/agentTools";
import { Finished, runAgent } from "./core/agentLoop";
import type { Entry } from "./core/history";
import { t } from "./core/i18n";
import { ExternalTool, McpServer, McpSettings, describeMcp, externalTools, isAllowed } from "./core/mcp";
import type { ServerInfo, SourceFile, ToolCall } from "./core/models";
import { addProjectNote } from "./core/notes";
import { Autonomy, PermissionRequest, Permissions } from "./core/permissions";
import { CancelledError, DevFactoryApi } from "./core/serverClient";
import { Tool, ToolError, Toolbox, numberArg, required, textArg } from "./core/toolbox";
import { askWithTools } from "./core/toolLoop";
import { WorkChange, WorkCopy, mergeChanges } from "./core/workCopy";
import { git, toFull } from "./core/workspace";
import { readCurrent } from "./editorOps";
import { Host, Prompt, describe, settings } from "./host";
import { describeCall, projectTools, unsavedFiles } from "./projectTools";

const ALLOWED_KEY = "devfactory.agentAllowed";
const MAX_HELPERS = 4;
const HELPERS_AT_ONCE = 2;
const MAX_ACTIVITY = 200;
/** How long a language extension may take to look at a changed file. */
const PROBLEMS_MS = 6000;
const QUIET_MS = 1200;
const RENAME_TRIES = 6;
const RENAME_WAIT_MS = 2000;

/** What the agent leaves: the changes for the developer to decide, and how sure they can be of them. */
export interface AgentResult {
  summary: string;
  /** The files as the developer has them now, and as the agent leaves them. */
  files: SourceFile[];
  changes: Array<{ path: string; content: string | undefined }>;
  /** The check passes, or the project has none. */
  sound: boolean;
  tokens: number;
  /** It stopped half way: there may be changes all the same. */
  failure: unknown;
}

export interface AgentTask {
  task: string;
  context: ReadContext;
  guide: string | undefined;
  /** Changes of this chat still to be decided: the agent goes on from them. */
  proposed: Array<{ path: string; content: string | undefined }>;
  signal: AbortSignal;
}

export class Agent {
  constructor(private readonly host: Host, private readonly memory: vscode.Memento) {}

  /** Forgets what was allowed for good in this project. */
  async forgetPermissions(): Promise<void> {
    await this.memory.update(ALLOWED_KEY, undefined);
  }

  async run(client: DevFactoryApi, info: ServerInfo | undefined, { task, context, guide, proposed, signal }: AgentTask): Promise<AgentResult> {
    const { root } = context;
    const { agentPermissions: autonomy, checkCommand, agentMaxRounds, agentMaxTokens } = settings();
    const entry = this.host.reply({ role: "assistant", kind: "agent", text: "", streaming: true, looked: [t("Copying the project…")], plan: [] });
    const show = (change: Partial<Extract<Entry, { kind: "agent" }>>) => {
      this.host.history.update(entry.id, change as Partial<Entry>, false);
      this.host.notify();
    };
    const activity: string[] = [];
    const did = (what: string) => {
      activity.push(what);
      show({ looked: activity.slice(-MAX_ACTIVITY) });
    };
    let copy: WorkCopy | undefined;
    let servers: McpServer[] = [];
    let text = "";
    try {
      copy = await WorkCopy.create(root, unsavedFiles(root), proposed, signal);
      const check = checkCommand || detectCheckCommand(copy.folder);
      servers = await this.connect(info?.mcp_allowed ?? ["*"], did, signal);
      const external = externalTools(servers);
      const permissions = this.permissions(autonomy, signal);
      const box = this.toolbox(root, copy);
      const tools = new AgentTools(copy, box, permissions, check, (plan) => show({ plan }));
      this.addEditorTools(box, tools, copy, { client, info, root, autonomy, signal, did });
      for (const [name, { server, tool }] of external) {
        box.tools[name] = async (args) => {
          await tools.allow({ kind: "external", key: `${server.name}/${tool}`, title: t("Use {0} of {1}", tool, server.name), detail: JSON.stringify(args, null, 2) });
          return server.call(tool, args, signal);
        };
      }
      const request = {
        question: task, files: context.files, selection: context.selection, guide,
        environment: environmentText(check, autonomy), external: [...external.values()].map((e): ExternalTool => e.described),
      };
      const run = (call: ToolCall, limit: number) => {
        if (call.name !== "update_plan") {
          did(external.has(call.name) ? t("Used {0}", call.name.replace("__", " · ")) : describeCall(call));
        }
        return box.run(call, limit, signal);
      };
      const done = await runAgent({
        send: (use) => {
          text = "";
          show({ text });
          return client.agentStream({ ...request, ...use }, (piece) => {
            text += piece;
            show({ text });
          }, signal);
        },
        run,
        verify: async () => {
          if (!(await tools.needsCheck())) {
            return undefined;
          }
          const call: ToolCall = { id: `check-${activity.length}`, name: "run_check", arguments: {} };
          const { text: found } = await run(call, 12_000);
          // It passes, or the developer does not want it to run: nothing to go on from.
          return tools.checked?.result.exitCode === 0 || tools.checkRefused ? undefined : { call, text: found };
        },
        names: Object.keys(box.tools).filter((name) => !external.has(name)),
        limit: info?.tool_chars ?? 60_000, maxRounds: agentMaxRounds, maxTokens: agentMaxTokens, signal,
        onTokens: (tokens) => this.host.say(this.host.isDemo ? "" : t("{0} tokens.", tokens)),
      });
      const sound = !check || (tools.checked?.result.exitCode === 0 && !(await tools.needsCheck()));
      const result = await this.collect(root, copy, { summary: checkText(check, tools), sound: sound && !done.stopped, tokens: done.tokens, failure: undefined });
      this.host.history.update(entry.id, { text: endText(done), streaming: false } as Partial<Entry>);
      return result;
    } catch (error) {
      this.host.history.update(entry.id, { text, streaming: false } as Partial<Entry>);
      // What it had done is not lost: the developer decides.
      const failure = signal.aborted ? new CancelledError() : error;
      const left = copy && (await this.collect(root, copy, { summary: t("Not finished: this is what was done so far."), sound: false, tokens: 0, failure }).catch(() => undefined));
      if (!left?.files.length && !left?.changes.length) {
        throw failure;
      }
      return left;
    } finally {
      servers.forEach((server) => server.close());
      copy?.dispose();
    }
  }

  /** The changes, over the files as the developer has them now (they may have gone on working meanwhile). */
  private async collect(root: string, copy: WorkCopy, base: Omit<AgentResult, "files" | "changes">): Promise<AgentResult> {
    const { changes, skipped } = await copy.changes();
    const files: SourceFile[] = [];
    const wanted: AgentResult["changes"] = [];
    const clashes: string[] = [];
    for (const change of changes) {
      const current = await readCurrent(vscode.Uri.file(toFull(root, change.path)));
      if (current !== undefined) {
        files.push({ path: change.path, content: current });
      }
      const merged = await mergeWith(current, change);
      wanted.push({ path: change.path, content: merged.content });
      if (merged.clash) {
        clashes.push(change.path);
      }
    }
    const notes = [
      base.summary,
      clashes.length ? t("You changed these files meanwhile, in the same lines: check that nothing of yours is lost: {0}.", clashes.join(", ")) : "",
      skipped.length ? t("Not included, because they are not text or may hold secrets: {0}.", skipped.slice(0, 10).join(", ")) : "",
    ];
    return { ...base, files, changes: wanted, summary: notes.filter(Boolean).join("\n\n"), sound: base.sound && !clashes.length };
  }

  private permissions(autonomy: Autonomy, signal: AbortSignal): Permissions {
    const allowed = () => this.memory.get<string[]>(ALLOWED_KEY, []);
    return new Permissions(autonomy, async (request, { always, risk }) => {
      const reply = await this.host.prompt(permissionPrompt(request, always, risk), signal);
      return { answer: reply.value === "once" || reply.value === "always" ? reply.value : "no", comment: reply.text };
    }, { has: (key) => allowed().includes(key), add: (key) => void this.memory.update(ALLOWED_KEY, [...allowed(), key]) });
  }

  /** Reading and searching happen in the copy, with what the agent changed; the commits are those of the project. */
  private toolbox(root: string, copy: WorkCopy): Toolbox {
    const editor = { read: async (relative: string) => copy.read(relative), unsaved: () => [] };
    const box = new Toolbox(copy.folder, editor);
    const project = new Toolbox(root, editor);
    const mine = box.tools.git_changes;
    delete box.tools.git_history;
    if (project.tools.git_history) {
      box.tools.git_history = project.tools.git_history;
      box.tools.git_changes = (args, limit, signal) => (textArg(args, "commit") ? project.tools.git_changes : mine)(args, limit, signal);
    }
    return box;
  }

  private addEditorTools(box: Toolbox, tools: AgentTools, copy: WorkCopy, { client, info, root, autonomy, signal, did }: { client: DevFactoryApi; info: ServerInfo | undefined; root: string; autonomy: Autonomy; signal: AbortSignal; did: (what: string) => void }): void {
    const project = projectTools(root, 60_000, [], () => undefined);
    const asItWas = (name: string): Tool => async (args, limit) => {
      const { text } = await project.run({ id: "", name, arguments: args }, limit - 60, signal);
      return `(In the project as it was before your changes)\n${text}`;
    };
    Object.assign(box.tools, {
      find_definition: asItWas("find_definition"),
      find_references: asItWas("find_references"),
      list_problems: async (args) => problemsIn(copy, textArg(args, "path") ? [await box.resolve(required(args, "path"))] : (await copy.changes()).changes.filter((c) => c.after !== undefined).map((c) => c.path)),
      rename_symbol: (args) => rename(box, tools, copy, args),
      remember: async (args) => {
        const note = required(args, "note");
        await tools.allow({ kind: "note", key: "", title: t("Remember this about the project, in every chat"), detail: note });
        addProjectNote(root, note);
        return "Written down.";
      },
      ask_helpers: (args) => this.helpers(client, info, root, args, signal, did),
    } satisfies Record<string, Tool>);
    if (autonomy === "ask") {
      box.tools.ask_developer = async (args) => {
        const options = (Array.isArray(args.options) ? args.options : []).map(String).filter(Boolean).slice(0, 4);
        const reply = await this.host.prompt({ kind: "question", title: required(args, "question"), options: options.map((label) => ({ value: label, label })), input: true }, signal);
        return `The developer answers: ${reply.text || reply.value || "(nothing)"}`;
      };
    }
  }

  /** Several questions about the code at once, each with its own conversation that only reads. */
  private async helpers(client: DevFactoryApi, info: ServerInfo | undefined, root: string, args: Record<string, unknown>, signal: AbortSignal, did: (what: string) => void): Promise<string> {
    const questions = (Array.isArray(args.questions) ? args.questions : []).map(String).filter((q) => q.trim()).slice(0, MAX_HELPERS);
    if (!questions.length) {
      throw new ToolError('"questions" is missing.');
    }
    const answers: string[] = [];
    let next = 0;
    const helper = async () => {
      for (let i = next++; i < questions.length; i = next++) {
        const tools = projectTools(root, Math.floor((info?.tool_chars ?? 60_000) / 2), [], (call) => did(`${t("Helper {0}", i + 1)}: ${describeCall(call)}`));
        try {
          const { reply } = await askWithTools((use) => client.askStream({ question: questions[i], files: [], ...use }, () => undefined, signal), tools, signal);
          answers[i] = reply.answer;
        } catch (error) {
          signal.throwIfAborted();
          answers[i] = `Error: ${describe(error)}`;
        }
      }
    };
    await Promise.all(Array.from({ length: HELPERS_AT_ONCE }, helper));
    return questions.map((question, i) => `## ${question}\n\n${answers[i]}`).join("\n\n");
  }

  /** The developer's MCP servers that the company allows. One that fails does not stop the task. */
  private async connect(allowed: string[], did: (what: string) => void, signal: AbortSignal): Promise<McpServer[]> {
    const connected = await Promise.all(Object.entries(settings().mcpServers).map(async ([name, server]: [string, McpSettings]) => {
      if (!isAllowed(server, allowed)) {
        did(t("{0} is not used: your company's server does not allow “{1}”", name, describeMcp(server)));
        return undefined;
      }
      try {
        const connection = await McpServer.connect(name, server, signal);
        did(t("Connected to {0} ({1} tools)", name, connection.tools.length));
        return connection;
      } catch (error) {
        did(t("{0} could not be started: {1}", name, describe(error)));
        return undefined;
      }
    }));
    return connected.filter((server) => server !== undefined);
  }
}

function permissionPrompt(request: PermissionRequest, always: boolean, risk: string | undefined): Prompt {
  const lasting = request.kind === "edit" ? t("Allow all changes in this task") : t("Always in this project");
  return {
    kind: "permission", title: request.title, reason: request.reason, detail: request.detail, diff: request.kind === "edit",
    warning: request.kind === "external" ? t("This tool belongs to another program: it gets what is shown here, and may act outside this project.") : risk ? riskText() : undefined,
    options: [{ value: "once", label: t("Allow") }, ...(always ? [{ value: "always", label: lasting }] : []), { value: "no", label: t("No") }],
    input: true,
  };
}

function riskText(): string {
  return t("Look at it twice: it could affect things outside this project.");
}

function environmentText(check: string | undefined, autonomy: Autonomy): string {
  const windows = process.platform === "win32";
  return [
    `System: ${windows ? "Windows, commands run in cmd.exe" : `${process.platform}, commands run in /bin/sh`}.`,
    check ? `run_check runs: ${check}` : "No tests or build were found, so there is no run_check: check your work in another way if you can.",
    "Installed dependencies are shared with the project. Files that Git ignores are not in the copy.",
    autonomy === "ask" ? "The developer is asked for permission for each change and command." : "Nobody is watching: decide by yourself, and say in the final answer what you assumed. Risky commands are refused.",
  ].join("\n");
}

/** What the developer should know about the check, whatever the model says. */
function checkText(command: string | undefined, { checked, checkRefused }: AgentTools): string {
  if (!command) {
    return t("Not tried: no tests or build were found in the project (setting devfactory.checkCommand).");
  }
  if (!checked || checkRefused) {
    return t("Not tried: `{0}` has not run.", command);
  }
  return checked.result.exitCode === 0 ? t("Tried with `{0}`: it passes.", command) : t("Careful: `{0}` still fails with these changes.", command);
}

function endText({ text, stopped }: Finished): string {
  const why = stopped === "rounds"
    ? t("Stopped: it reached the most steps a task may take (setting devfactory.agentMaxRounds).")
    : stopped ? t("Stopped: it reached the most tokens a task may use (setting devfactory.agentMaxTokens).") : "";
  return [text, why].filter(Boolean).join("\n\n");
}

async function mergeWith(current: string | undefined, { before, after }: WorkChange): Promise<{ content: string | undefined; clash: boolean }> {
  const same = (current === undefined) === (before === undefined) && (current ?? "").replace(/\r\n/g, "\n") === (before ?? "");
  if (same) {
    return { content: after, clash: false };
  }
  const merged = current !== undefined && before !== undefined && after !== undefined ? await mergeChanges(current, before, after) : undefined;
  return merged === undefined ? { content: after, clash: true } : { content: merged, clash: false };
}

/** Opens files of the copy, so the language extensions look at them, and waits until they say something. */
async function problemsIn(copy: WorkCopy, files: string[]): Promise<string> {
  const documents = await Promise.all(files.slice(0, 20).map((file) => openFresh(copy, file)));
  const uris = new Set(documents.map((d) => d.uri.toString()));
  await new Promise<void>((resolve) => {
    let quiet: NodeJS.Timeout | undefined;
    const end = () => {
      clearTimeout(quiet);
      clearTimeout(longest);
      listener.dispose();
      resolve();
    };
    const longest = setTimeout(end, documents.length ? PROBLEMS_MS : 0);
    const listener = vscode.languages.onDidChangeDiagnostics((event) => {
      if (event.uris.some((uri) => uris.has(uri.toString()))) {
        clearTimeout(quiet);
        quiet = setTimeout(end, QUIET_MS);
      }
    });
  });
  const found = documents.flatMap((document, i) => vscode.languages.getDiagnostics(document.uri)
    .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
    .map((d) => `${files[i]}:${d.range.start.line + 1}: ${d.severity === vscode.DiagnosticSeverity.Error ? "error" : "warning"}: ${d.message}`));
  return found.join("\n") || "The IDE shows no problems in those files. Not every language is checked in the copy: run_check is what counts.";
}

/** A file of the copy as it is on the disk, also when VS Code had read it before a change. */
async function openFresh(copy: WorkCopy, relative: string): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(copy.full(relative)));
  const wanted = (copy.read(relative) ?? "").replace(/^\uFEFF/, "");
  if (document.getText() !== wanted) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), wanted);
    await vscode.workspace.applyEdit(edit);
    await document.save();
  }
  return document;
}

/** Renames with the language extension, in the copy: every file it touches is asked for as a change. */
async function rename(box: Toolbox, tools: AgentTools, copy: WorkCopy, args: Record<string, unknown>): Promise<string> {
  const file = await box.resolve(required(args, "path"));
  const name = required(args, "name");
  const next = required(args, "new_name");
  const document = await openFresh(copy, file);
  const line = (numberArg(args, "line") ?? 1) - 1;
  const near = [0, -1, 1, -2, 2, -3, 3].map((d) => line + d).find((l) => l >= 0 && l < document.lineCount && document.lineAt(l).text.includes(name));
  if (near === undefined) {
    throw new ToolError(`${name} is not in ${file}:${line + 1}.`);
  }
  const position = new vscode.Position(near, document.lineAt(near).text.indexOf(name));
  const ask = async () => {
    const edit = await Promise.resolve(vscode.commands.executeCommand<vscode.WorkspaceEdit>("vscode.executeDocumentRenameProvider", document.uri, position, next)).catch(() => undefined);
    return (edit?.entries() ?? []).filter(([, edits]) => edits.length);
  };
  let touched = await ask();
  // The language extension may still be loading the copy, and know only some files: until it says the same twice.
  for (let tries = 0, before = -1; tries < RENAME_TRIES && touched.length !== before; tries++) {
    before = touched.length;
    await new Promise((resolve) => setTimeout(resolve, RENAME_WAIT_MS));
    touched = await ask();
  }
  if (!touched.length) {
    throw new ToolError(`The IDE cannot rename ${name} in this language: use search_code and edit_file.`);
  }
  const written: string[] = [];
  for (const [uri, edits] of touched) {
    const relative = path.relative(copy.folder, uri.fsPath).split(path.sep).join("/");
    if (relative.startsWith("..") || path.isAbsolute(relative) || relative.split("/").includes("node_modules")) {
      throw new ToolError(`${name} is also used outside the project: it cannot be renamed.`);
    }
    const before = copy.read(relative) ?? "";
    const mark = before.startsWith("\uFEFF") ? "\uFEFF" : "";
    await tools.change(relative, before, mark + applyTextEdits(before.slice(mark.length), edits.map((e) => ({ start: e.range.start, end: e.range.end, text: e.newText }))));
    written.push(`${relative} (${edits.length})`);
  }
  const left = (await git(copy.folder, ["grep", "--untracked", "-lwF", "-e", name]).catch(() => "")).trim(); // it fails if there is none
  return `Renamed in: ${written.join(", ")}.${left ? `\n${name} is still written in these files. See whether they mean the same thing, and change them too if so:\n${left.split("\n").slice(0, 30).join("\n")}` : ""}`;
}

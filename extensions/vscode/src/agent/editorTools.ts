// The tools of the agent that need the editor: what a name means, its problems and renaming it, all in the copy.
import * as path from "node:path";
import * as vscode from "vscode";
import { AgentTools, applyTextEdits } from "../core/agentTools";
import { t } from "../core/i18n";
import { addProjectNote } from "../core/notes";
import { numberArg, required, textArg, Tool, Toolbox, ToolError } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";
import { git } from "../core/workspace";
import { isSchemaAllowed } from "../databaseConsent";
import { openDocument } from "../editorOps";
import { settings } from "../host";
import { outlineFrom, projectTools } from "../projectTools";
import { askHelpers } from "./helpers";
import type { Job } from "./job";

/** How long a language extension may take to look at a changed file. */
const PROBLEMS_MS = 6000;
const QUIET_MS = 1200;
const RENAME_TRIES = 6;
const RENAME_WAIT_MS = 2000;

/** Reading and searching happen in the copy, with what the agent changed; the commits are those of the project. */
export function copyToolbox(root: string, copy: WorkCopy): Toolbox {
  const editor = { read: async (relative: string) => copy.read(relative), unsaved: () => [], outline: async (relative: string) => outlineFrom((await openFresh(copy, relative)).uri) };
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

/** Adds to `box` what the language extensions know, and what the agent may ask. */
export function addEditorTools(box: Toolbox, tools: AgentTools, copy: WorkCopy, job: Job): void {
  const { root, permissions: { autonomy }, task } = job;
  const { signal } = task;
  const project = projectTools(root, 60_000, [], () => undefined);
  const asItWas = (name: string): Tool => async (args, limit) => {
    const { text } = await project.run({ id: "", name, arguments: args }, limit - 60, signal);
    return `(In the project as it was before your changes)\n${text}`;
  };
  Object.assign(box.tools, {
    find_definition: asItWas("find_definition"),
    find_references: asItWas("find_references"),
    find_implementations: asItWas("find_implementations"),
    find_calls: asItWas("find_calls"),
    ...(project.names.includes("database_schema") && { database_schema: async (args: Record<string, unknown>, limit: number) => {
      if (autonomy === "auto" && !isSchemaAllowed(root, settings().databaseSchemaCommand)) {
        throw new ToolError("the developer has not allowed the command that writes the schema yet, and nobody is being asked now. Go on without it, and say so in the final answer.");
      }
      return project.run({ id: "", name: "database_schema", arguments: args }, limit, signal);
    } }),
    list_problems: async (args) => problemsIn(copy, textArg(args, "path") ? [await box.resolve(required(args, "path"))] : (await copy.changes()).changes.filter((c) => c.after !== undefined).map((c) => c.path)),
    rename_symbol: (args) => rename(box, tools, copy, args),
    remember: async (args) => {
      const note = required(args, "note");
      await tools.allow({ kind: "note", key: "", title: t("Remember this about the project, in every chat"), detail: note });
      addProjectNote(root, note);
      return "Written down.";
    },
    ask_helpers: (args) => askHelpers(args, job),
  } satisfies Record<string, Tool>);
  if (autonomy === "ask") {
    box.tools.ask_developer = async (args) => {
      const options = (Array.isArray(args.options) ? args.options : []).map(String).filter(Boolean).slice(0, 4);
      const reply = await task.prompt({ kind: "question", title: required(args, "question"), options: options.map((label) => ({ value: label, label })), input: true });
      return `The developer answers: ${reply.text || reply.value || "(nothing)"}`;
    };
  }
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
  const document = await openDocument(vscode.Uri.file(copy.full(relative)));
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

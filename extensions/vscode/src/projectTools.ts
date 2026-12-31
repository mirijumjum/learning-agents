// The model's tools inside VS Code: those of core/toolbox plus what the language extensions know (definitions,
// uses and problems), and how the chat names each one.
import * as path from "node:path";
import * as vscode from "vscode";
import { Problem, problemsText } from "./core/context";
import { readSchema, schemaParts } from "./core/databaseSchema";
import { t } from "./core/i18n";
import type { SourceFile, ToolCall } from "./core/models";
import type { OutlineItem } from "./core/outline";
import type { Tools } from "./core/toolLoop";
import { Editor, Tool, ToolError, Toolbox, numberArg, required, textArg } from "./core/toolbox";
import { toFull, toRelative } from "./core/workspace";
import { mayReadSchema } from "./databaseConsent";
import { readProject, unsavedDocuments } from "./editorOps";
import { settings } from "./host";

const LANGUAGE_TIMEOUT = 15_000;
const MAX_PLACES = 100;

/** `known` are files the message already carries, as it carries them (a proposal still to decide may change them). */
export function projectTools(root: string, limit: number, known: SourceFile[], onCall: (call: ToolCall) => void): Tools {
  const box = new Toolbox(root, vscodeEditor(root, known));
  const command = settings().databaseSchemaCommand;
  let schema: Promise<string> | undefined;
  Object.assign(box.tools, {
    find_definition: (args) => findDefinition(box, required(args, "name")),
    find_references: (args) => findReferences(box, args),
    find_implementations: (args) => findImplementations(box, args),
    find_calls: (args) => findCalls(box, args),
    ...(command && {
      database_schema: async (args: Record<string, unknown>, _limit: number, signal: AbortSignal) => {
        if (!(await mayReadSchema(root, command))) {
          throw new ToolError("the developer does not want that command to run. Go on without the schema.");
        }
        schema ??= readSchema(command, root, signal);
        return schemaParts(await schema, textArg(args, "contains"));
      },
    } satisfies Record<string, Tool>),
    list_problems: (args) => listProblems(box, textArg(args, "path")),
  } satisfies Record<string, Tool>);
  return { names: Object.keys(box.tools), limit, onCall, run: (call, room, signal) => box.run(call, room, signal) };
}

function inside(root: string, uri: vscode.Uri): string | undefined {
  try {
    return uri.scheme === "file" ? toRelative(root, uri.fsPath) : undefined;
  } catch {
    return undefined;
  }
}

function vscodeEditor(root: string, known: SourceFile[]): Editor {
  return {
    read: async (relative) => known.find((f) => f.path === relative)?.content ?? readProject(vscode.Uri.file(toFull(root, relative))),
    unsaved: () => unsavedFiles(root),
    outline: (relative) => outlineFrom(vscode.Uri.file(toFull(root, relative))),
  };
}

/** The names in a file, by its language extension. Those inside a function say little. */
export async function outlineFrom(uri: vscode.Uri): Promise<OutlineItem[]> {
  await vscode.workspace.openTextDocument(uri);
  const functions = [vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor];
  const read = (symbols: vscode.DocumentSymbol[], depth: number): OutlineItem[] => symbols.flatMap(({ kind, name, detail, range, children }) => [
    { kind: vscode.SymbolKind[kind].toLowerCase(), name: detail && functions.includes(kind) && detail.startsWith("(") ? name + detail : name, start: range.start.line + 1, end: range.end.line + 1, depth },
    ...(functions.includes(kind) ? [] : read(children ?? [], depth + 1)),
  ]);
  const found = await fromLanguage<vscode.DocumentSymbol | vscode.SymbolInformation>("vscode.executeDocumentSymbolProvider", uri);
  return found.flatMap((symbol) => ("range" in symbol
    ? read([symbol], 0)
    : [{ kind: vscode.SymbolKind[symbol.kind].toLowerCase(), name: symbol.name, start: symbol.location.range.start.line + 1, end: symbol.location.range.end.line + 1, depth: 0 }]));
}

/** The open files of the project with changes that are not saved. */
export function unsavedFiles(root: string): SourceFile[] {
  return unsavedDocuments().map(({ uri, content }) => ({ path: inside(root, uri) ?? "", content })).filter((f) => f.path);
}

/** A command of the language extensions, that may be slow to wake up or not exist. */
async function fromLanguage<T>(command: string, ...args: unknown[]): Promise<T[]> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T[]>((resolve) => (timer = setTimeout(() => resolve([]), LANGUAGE_TIMEOUT)));
  try {
    return await Promise.race([vscode.commands.executeCommand<T[]>(command, ...args).then((found) => found ?? [], () => []), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Places as "path:line: text", only those of files the model may read. */
async function describePlaces(box: Toolbox, places: Array<{ uri: vscode.Uri; range: vscode.Range; inside?: string }>): Promise<string[]> {
  const allowed = await box.paths();
  const seen = new Set<string>();
  const described: string[] = [];
  for (const { uri, range, inside: name } of places) {
    const relative = inside(box.root, uri);
    const file = relative && allowed.get(relative.toLowerCase());
    const where = `${file}:${range.start.line + 1}`;
    if (!file || seen.has(where) || described.length >= MAX_PLACES) {
      continue;
    }
    seen.add(where);
    const text = (await readProject(uri))?.split(/\r?\n/)[range.start.line]?.trim().slice(0, 200) ?? "";
    described.push(`${where}: ${name ? `(in ${name}) ` : ""}${text}`);
  }
  return described;
}

async function findDefinition(box: Toolbox, name: string): Promise<string> {
  const short = name.split(/[.:#]+/).pop() || name;
  const symbols = await fromLanguage<vscode.SymbolInformation>("vscode.executeWorkspaceSymbolProvider", short);
  // Some languages add the parameters to the name: "Add(int, int)".
  const exact = symbols.filter((s) => s.name.replace(/\(.*$/, "") === short);
  const places = await describePlaces(box, exact.map((s) => s.location));
  return places.length ? places.join("\n") : `The IDE does not know where ${short} is defined: use search_code.`;
}

/** Where a name is, by the file and line the model says. */
async function placeOf(box: Toolbox, args: Record<string, unknown>): Promise<{ uri: vscode.Uri; position: vscode.Position; name: string }> {
  const file = await box.resolve(required(args, "path"));
  const name = required(args, "name").split(/[.:#]+/).pop()!;
  const line = numberArg(args, "line");
  if (line === undefined) {
    throw new ToolError('"line" is missing.');
  }
  const uri = vscode.Uri.file(path.join(box.root, file));
  const document = await vscode.workspace.openTextDocument(uri);
  // Models miscount lines: the nearest one with the name.
  const near = [0, -1, 1, -2, 2, -3, 3].map((d) => line - 1 + d).find((l) => l >= 0 && l < document.lineCount && document.lineAt(l).text.includes(name));
  if (near === undefined) {
    throw new ToolError(`${name} is not in ${file}:${line}.`);
  }
  return { uri, position: new vscode.Position(near, document.lineAt(near).text.indexOf(name)), name };
}

async function findImplementations(box: Toolbox, args: Record<string, unknown>): Promise<string> {
  const { uri, position, name } = await placeOf(box, args);
  const found = await fromLanguage<vscode.Location | vscode.LocationLink>("vscode.executeImplementationProvider", uri, position);
  const places = await describePlaces(box, found.map((p) => ("targetUri" in p ? { uri: p.targetUri, range: p.targetSelectionRange ?? p.targetRange } : p)));
  return places.length ? places.join("\n") : `The IDE knows no implementations of ${name}: use search_code.`;
}

async function findCalls(box: Toolbox, args: Record<string, unknown>): Promise<string> {
  const { uri, position, name } = await placeOf(box, args);
  const [item] = await fromLanguage<vscode.CallHierarchyItem>("vscode.prepareCallHierarchy", uri, position);
  const callees = args.direction === "callees";
  const found = !item ? [] : callees
    ? (await fromLanguage<vscode.CallHierarchyOutgoingCall>("vscode.provideOutgoingCalls", item)).map(({ to }) => ({ uri: to.uri, range: to.selectionRange }))
    : (await fromLanguage<vscode.CallHierarchyIncomingCall>("vscode.provideIncomingCalls", item)).flatMap(({ from, fromRanges }) => fromRanges.map((range) => ({ uri: from.uri, range, inside: from.name })));
  const places = await describePlaces(box, found);
  return places.length ? places.join("\n") : `The IDE knows no ${callees ? "functions of the project that it calls" : "calls"} for ${name}: use ${callees ? "read_file" : "find_references or search_code"}.`;
}

async function findReferences(box: Toolbox, args: Record<string, unknown>): Promise<string> {
  const { uri, position, name } = await placeOf(box, args);
  const places = await describePlaces(box, await fromLanguage<vscode.Location>("vscode.executeReferenceProvider", uri, position));
  return places.length ? `${places.length} uses:\n${places.join("\n")}` : `The IDE does not know the uses of ${name}: use search_code.`;
}

async function listProblems(box: Toolbox, wanted: string | undefined): Promise<string> {
  const only = wanted && await box.resolve(wanted);
  const allowed = await box.paths();
  const problems: Problem[] = [];
  for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
    const relative = inside(box.root, uri);
    const file = relative && allowed.get(relative.toLowerCase());
    if (!file || (only && file !== only)) {
      continue;
    }
    for (const d of diagnostics.filter((x) => x.severity <= vscode.DiagnosticSeverity.Warning)) {
      problems.push({ path: file, line: d.range.start.line + 1, severity: d.severity === vscode.DiagnosticSeverity.Error ? "error" : "warning", message: d.message, source: d.source });
    }
  }
  problems.sort((a, b) => a.severity.localeCompare(b.severity));
  return problemsText(problems) || "The IDE shows no problems (it may only check the files that are open).";
}

/** What the model is looking at or doing, for the chat. */
export function describeCall({ name, arguments: args }: ToolCall): string {
  const file = textArg(args, "path") ?? textArg(args, "folder") ?? "";
  switch (name) {
    case "list_files":
      return file ? t("Listed the files of {0}", file) : t("Listed the project's files");
    case "search_code":
      return t("Searched for “{0}”", textArg(args, "query") ?? "");
    case "read_file": {
      const start = numberArg(args, "start_line");
      const end = numberArg(args, "end_line");
      return start || end ? t("Read {0}, lines {1}–{2}", file, start ?? 1, end ?? "…") : t("Read {0}", file);
    }
    case "find_definition":
      return t("Looked for where {0} is defined", textArg(args, "name") ?? "");
    case "find_references":
      return t("Looked for where {0} is used", textArg(args, "name") ?? "");
    case "file_outline":
      return t("Looked at what {0} has", file);
    case "find_implementations":
      return t("Looked for what implements {0}", textArg(args, "name") ?? "");
    case "find_calls":
      return args.direction === "callees" ? t("Looked for what {0} calls", textArg(args, "name") ?? "") : t("Looked for who calls {0}", textArg(args, "name") ?? "");
    case "database_schema":
      return t("Looked at the tables of the database");
    case "list_problems":
      return t("Looked at the errors and warnings");
    case "git_history":
      return file ? t("Looked at the commits of {0}", file) : t("Looked at the latest commits");
    case "git_changes": {
      const commit = textArg(args, "commit");
      return commit ? t("Looked at commit {0}", commit) : t("Looked at the uncommitted changes");
    }
    case "edit_file":
    case "write_file":
      return t("Writing {0}", file);
    case "delete_file":
      return t("Deleting {0}", file);
    case "rename_symbol":
      return t("Renaming {0} to {1}", textArg(args, "name") ?? "", textArg(args, "new_name") ?? "");
    case "run_check":
      return t("Running the project's check");
    case "run_tests":
      return t("Running some tests: {0}", [...(Array.isArray(args.files) ? args.files.map(String) : []), textArg(args, "name") ?? ""].filter(Boolean).join(", "));
    case "run_command":
      return t("Running {0}", textArg(args, "command") ?? "");
    case "prove_fix":
      return t("Trying the test of the fix, without it and with it");
    case "start_app":
      return t("Starting {0}", textArg(args, "command") ?? "");
    case "call_app":
      return t("Called {0}", `${textArg(args, "method") ?? "GET"} ${textArg(args, "url") ?? ""}`);
    case "look_at_page":
      return t("Opened {0} in a browser", textArg(args, "url") ?? "");
    case "app_output":
      return t("Looked at what the application writes");
    case "stop_app":
      return t("Stopped the application");
    case "share_work":
      return t("Sharing the work with {0} helpers", Array.isArray(args.parts) ? args.parts.length : 0);
    case "read_page":
      return t("Read the page {0}", textArg(args, "url") ?? "");
    case "ask_developer":
      return t("Asked you: {0}", textArg(args, "question") ?? "");
    case "remember":
      return t("Writing down: {0}", textArg(args, "note") ?? "");
    case "ask_helpers":
      return t("Asking its helpers");
    default:
      return name;
  }
}

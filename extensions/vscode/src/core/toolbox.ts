// The tools the model can use to look at the project, run here, on the developer's computer. The server only
// passes on what the model asks for (server/src/devfactory/tools/catalog.py describes them to it). They only read, only
// inside the repository, and never what Git ignores or may hold secrets: what they return goes to the model.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { toText } from "./encoding";
import { globMatcher } from "./glob";
import { OutlineItem, outlineOf, outlineText } from "./outline";
import type { SourceFile, ToolCall } from "./models";
import { hasGit, hasPrivateKey, isGenerated, isSecret, repositoryFiles } from "./repository";
import { CancelledError } from "./serverClient";
import { GUIDE_FOLDER, git, gitBytes, gitDiff, isTextFile, normalize, toFull } from "./workspace";

const MAX_LISTED = 400;
const MAX_MATCHES = 100;
const MAX_LINE = 240;
const MAX_COMMITS = 30;
const MAX_DIFF = 5_000_000;
const MAX_CONTEXT = 5;
/** With lines around them, fewer places fit. */
const MAX_WITH_CONTEXT = 40;
const PATTERN_MS = 20_000;

export interface ToolResult {
  text: string;
  /** A file read whole: the model may change it. */
  opened?: SourceFile;
  /** A screenshot: a JPEG in base64. */
  image?: string;
}

export type Tool = (args: Record<string, unknown>, limit: number, signal: AbortSignal) => Promise<string | ToolResult>;

/** Something the model did wrong: it is told, so it can ask again. */
export class ToolError extends Error {}

/** What the editor knows better than the disk. */
export interface Editor {
  /** A file as it is now, unsaved changes included. */
  read(relative: string): Promise<string | undefined>;
  /** The open files with unsaved changes. */
  unsaved(): SourceFile[];
  /** What the language extensions know that a file has inside. Undefined or empty: nothing. */
  outline?(relative: string): Promise<OutlineItem[] | undefined>;
}

export function textArg(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function required(args: Record<string, unknown>, name: string): string {
  const value = textArg(args, name);
  if (value === undefined) {
    throw new ToolError(`"${name}" is missing.`);
  }
  return value;
}

export function numberArg(args: Record<string, unknown>, name: string): number | undefined {
  const value = Number(args[name]);
  return args[name] !== undefined && args[name] !== null && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : undefined;
}

/** The way models write a path, as the repository has it. */
export const cleanPath = (value: string) => value.replace(/\\/g, "/").replace(/^(\.?\/)+/, "").replace(/\/+$/, "");
const clipLine = (line: string) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line).trimEnd();

/** The lines of an output of Git. Each one is in the encoding of its file; with a zero in it, only that of `git grep -z`. */
function linesOf(raw: Buffer): string[] {
  const lines: string[] = [];
  for (let start = 0; start < raw.length;) {
    const end = raw.indexOf(10, start);
    const line = raw.subarray(start, end < 0 ? raw.length : end);
    const text = line.lastIndexOf(0) + 1;
    lines.push(line.subarray(0, text).toString("utf8") + toText(line.subarray(text)).text);
    start = end < 0 ? raw.length : end + 1;
  }
  return lines;
}

/** Models write \\d and (?:...), that an extended regular expression does not have. */
function extendedPattern(pattern: string): string {
  let inside = false;
  return pattern.replace(/\\.|\(\?:|\[\^?\]?|\]/g, (part) => {
    if (part === "\\d") {
      return inside ? "0-9" : "[0-9]";
    }
    if (part.startsWith("[")) {
      inside = true;
    } else if (part === "]") {
      inside = false;
    }
    return part === "(?:" && !inside ? "(" : part;
  });
}

/** The files of one repository, as the tools may see them. It lasts for one message. */
export class Toolbox {
  private listed: Promise<Map<string, string>> | undefined;
  readonly tools: Record<string, Tool>;

  constructor(readonly root: string, private readonly editor: Editor, private readonly withGit = hasGit(root)) {
    this.tools = {
      list_files: (args) => this.listFiles(args),
      search_code: (args, _limit, signal) => this.search(args, signal),
      read_file: (args, limit) => this.readFile(args, limit),
      file_outline: (args) => this.outline(args),
    };
    if (withGit) {
      this.tools.git_history = (args, _limit, signal) => this.history(args, signal);
      this.tools.git_changes = (args, _limit, signal) => this.changes(args, signal);
    }
  }

  /** Runs what the model asked for. What goes wrong is told to the model; only a cancellation stops everything. */
  async run(call: ToolCall, limit: number, signal: AbortSignal): Promise<ToolResult> {
    const tool = Object.hasOwn(this.tools, call.name) ? this.tools[call.name] : undefined;
    try {
      const result = tool ? await tool(call.arguments, limit, signal) : `Error: there is no tool "${call.name}".`;
      const { text, opened, image }: ToolResult = typeof result === "string" ? { text: result } : result;
      return text.length > limit ? { text: `${text.slice(0, Math.max(0, limit - 60))}\n(cut: ask for something more specific)`, image } : { text, opened, image };
    } catch (error) {
      if (signal.aborted) {
        throw new CancelledError();
      }
      return { text: `Error: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** The paths that may be read, by their lower case. */
  async paths(): Promise<Map<string, string>> {
    this.listed ??= repositoryFiles(this.root).then((files) => new Map(files.filter((f) => !isSecret(f.path)).map((f) => [f.path.toLowerCase(), f.path])));
    return this.listed;
  }

  /** Files were added or deleted: list them again when they are needed. */
  forget(): void {
    this.listed = undefined;
  }

  /** The file the model means, or why it cannot have it. */
  async resolve(name: string): Promise<string> {
    const wanted = cleanPath(name);
    const paths = await this.paths();
    const found = paths.get(wanted.toLowerCase());
    if (found) {
      return found;
    }
    if (isSecret(wanted)) {
      throw new ToolError(`${wanted} cannot be read: it may hold secrets.`);
    }
    const base = wanted.toLowerCase().split("/").pop()!;
    const similar = [...paths.values()].filter((p) => p.toLowerCase().split("/").pop() === base).slice(0, 5);
    throw new ToolError(`there is no file ${wanted} in the project${similar.length ? `. Perhaps: ${similar.join(", ")}` : ", or Git ignores it."}`);
  }

  private async inFolder(args: Record<string, unknown>): Promise<string[]> {
    const all = [...(await this.paths()).values()];
    const folder = cleanPath(textArg(args, "folder") ?? "");
    if (!folder || folder === ".") {
      return all;
    }
    const inside = all.filter((p) => p.toLowerCase().startsWith(`${folder.toLowerCase()}/`));
    if (!inside.length) {
      throw new ToolError(`there is no folder ${folder} in the project.`);
    }
    return inside;
  }

  private async listFiles(args: Record<string, unknown>): Promise<string> {
    const contains = textArg(args, "contains")?.toLowerCase();
    const files = (await this.inFolder(args)).filter((p) => !contains || p.toLowerCase().includes(contains));
    if (!files.length) {
      return "No files.";
    }
    const more = files.length > MAX_LISTED ? `\n(and ${files.length - MAX_LISTED} more: ask for a folder)` : "";
    return `${files.length} files:\n${files.slice(0, MAX_LISTED).join("\n")}${more}`;
  }

  private async search(args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const query = required(args, "query");
    if (query.includes("\n")) {
      throw new ToolError("search for one line at a time.");
    }
    const like = textArg(args, "files");
    const matcher = like ? globMatcher(like) : () => true;
    if (!matcher) {
      throw new ToolError(`"files" cannot be understood: ${like}. Write it like *.cs or src/**/*.ts.`);
    }
    const files = new Set((await this.inFolder(args)).filter((p) => !isGenerated(p) && matcher(p)));
    const context = Math.min(numberArg(args, "context") ?? 0, MAX_CONTEXT);
    const most = context ? MAX_WITH_CONTEXT : MAX_MATCHES;
    const regex = args.regex === true;
    const unsaved = new Map(this.editor.unsaved().filter((f) => files.has(f.path)).map((f) => [f.path, f.content]));
    const matches: Array<{ file: string; line: number; text: string }> = [];
    let count = 0;
    const add = (file: string, line: number, text: string) => {
      count++;
      if (matches.length < most) {
        matches.push({ file, line, text: clipLine(text) });
      }
    };
    const addFound = (found: Buffer, wanted: (file: string) => boolean) => {
      for (const line of linesOf(found)) {
        const match = /^([^\0]+)\0(\d+)[\0:](.*)$/s.exec(line);
        if (match && files.has(match[1]) && wanted(match[1])) {
          add(match[1], Number(match[2]), match[3]);
        }
      }
    };
    const scan = (file: string, content: string) =>
      normalize(content).split("\n").forEach((text, i) => text.toLowerCase().includes(query.toLowerCase()) && add(file, i + 1, text));
    if (!regex) {
      for (const [file, content] of unsaved) {
        scan(file, content);
      }
    }
    if (regex) {
      await this.searchPattern(query, unsaved, addFound, signal);
    } else if (this.withGit) {
      // Its exit code is 1 when it finds nothing.
      addFound(await gitBytes(this.root, ["grep", "-z", "-n", "-I", "-i", "-F", "--untracked", "--full-name", "--no-color", "-e", query], signal, [1]), (file) => !unsaved.has(file));
    } else {
      for (const file of files) {
        signal.throwIfAborted();
        if (!unsaved.has(file) && isTextFile(toFull(this.root, file))) {
          scan(file, (await this.editor.read(file)) ?? "");
        }
      }
    }
    if (!count) {
      return `Nothing contains "${query}".`;
    }
    const head = `${count} matches${count > matches.length ? ` (the first ${matches.length})` : ""}:`;
    return `${head}\n${context ? await this.withContext(matches, context) : matches.map((m) => `${m.file}:${m.line}: ${m.text}`).join("\n")}`;
  }

  /** A pattern could take forever, so Git looks for it, in a program that can be stopped; also in what is not saved. */
  private async searchPattern(query: string, unsaved: Map<string, string>, add: (found: Buffer, wanted: (file: string) => boolean) => void, signal: AbortSignal): Promise<void> {
    const late = AbortSignal.timeout(PATTERN_MS);
    const grep = async (root: string, ...how: string[]) => {
      try {
        return await gitBytes(root, ["grep", "-z", "-n", "-I", "-i", "-E", "--no-color", ...how, "-e", extendedPattern(query)], AbortSignal.any([signal, late]), [1]);
      } catch (error) {
        signal.throwIfAborted();
        throw late.aborted ? new ToolError("the regular expression takes too long: write a simpler one.") : error;
      }
    };
    if (unsaved.size) {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "devfactory-search-"));
      try {
        for (const [file, content] of unsaved) {
          fs.mkdirSync(path.dirname(toFull(folder, file)), { recursive: true });
          fs.writeFileSync(toFull(folder, file), normalize(content));
        }
        add(await grep(folder, "--no-index"), () => true);
      } finally {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
      }
    }
    add(await grep(this.root, ...(this.withGit ? ["--untracked", "--full-name"] : ["--no-index", "--exclude-standard"])), (file) => !unsaved.has(file));
  }

  /** The matches with the lines around them: "12: " the match, "13- " what surrounds it. */
  private async withContext(matches: Array<{ file: string; line: number; text: string }>, around: number): Promise<string> {
    const shown: string[] = [];
    for (const file of new Set(matches.map((m) => m.file))) {
      const found = new Map(matches.filter((m) => m.file === file).map((m) => [m.line, m.text]));
      const content = (await this.editor.read(file)) ?? "";
      const lines = hasPrivateKey(content) ? [] : normalize(content).split("\n");
      const wanted = new Set([...found.keys()].flatMap((line) => Array.from({ length: 2 * around + 1 }, (_, i) => line - around + i)).filter((line) => found.has(line) || (line >= 1 && line <= lines.length)));
      shown.push(`${file}:`);
      let before = 0;
      for (const line of [...wanted].sort((a, b) => a - b)) {
        if (before && line > before + 1) {
          shown.push("...");
        }
        shown.push(found.has(line) ? `${line}: ${found.get(line)}` : `${line}- ${clipLine(lines[line - 1])}`);
        before = line;
      }
    }
    return shown.join("\n");
  }

  private async outline(args: Record<string, unknown>): Promise<string> {
    const file = await this.resolve(required(args, "path"));
    const content = await this.textOf(file);
    const known = await this.editor.outline?.(file);
    return outlineText(file, content.split(/\r?\n/).length, known?.length ? known : outlineOf(content, /\.(md|markdown)$/i.test(file)));
  }

  private async textOf(file: string): Promise<string> {
    const content = isTextFile(toFull(this.root, file)) ? await this.editor.read(file) : undefined;
    if (content === undefined) {
      throw new ToolError(`${file} is not a text file, or it is too large.`);
    }
    if (hasPrivateKey(content)) {
      throw new ToolError(`${file} cannot be read: it holds a private key.`);
    }
    return content;
  }

  private async readFile(args: Record<string, unknown>, limit: number): Promise<ToolResult> {
    const file = await this.resolve(required(args, "path"));
    const content = await this.textOf(file);
    const lines = normalize(content).split("\n");
    const start = numberArg(args, "start_line");
    const end = numberArg(args, "end_line");
    const whole = `=== FILE: ${file} ===\n${normalize(content).replace(/\n?$/, "\n")}=== END FILE ===`;
    if (start === undefined && end === undefined && whole.length <= limit) {
      return { text: whole, opened: { path: file, content } };
    }
    const from = Math.min(start ?? 1, lines.length);
    const shown: string[] = [];
    let room = limit - 300;
    for (let i = from; i <= Math.min(end ?? lines.length, lines.length); i++) {
      const line = `${i}: ${lines[i - 1]}`;
      room -= line.length + 1;
      if (room < 0) {
        break;
      }
      shown.push(line);
    }
    const last = from + shown.length - 1;
    const cut = last < Math.min(end ?? lines.length, lines.length) ? " It does not fit whole: ask for other lines if you need them." : "";
    return { text: `${file}, lines ${from}-${last} of ${lines.length} (with their numbers).${cut} Read only in part, it cannot be changed.\n${shown.join("\n")}` };
  }

  private async history(args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const wanted = textArg(args, "path");
    const only = wanted && !(await this.inFolder({ folder: wanted }).catch(() => undefined)) ? await this.resolve(wanted) : wanted && cleanPath(wanted);
    const log = await git(this.root, ["log", `-${MAX_COMMITS}`, "--no-color", "--date=short", "--format=%h %ad %s", ...(only ? ["--", `:(icase,literal)${only}`] : [])], signal);
    return log.trim() || "No commits.";
  }

  private async changes(args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const commit = textArg(args, "commit");
    if (commit !== undefined && !/^[0-9a-f]{4,40}$/i.test(commit)) {
      throw new ToolError("give the hash of a commit, as git_history shows it.");
    }
    const diff = commit === undefined
      ? await gitDiff(this.root, MAX_DIFF, signal)
      : await git(this.root, ["show", "--no-color", "--no-ext-diff", "--no-textconv", "--date=short", "--format=%h %ad %s%n%n%b", commit], signal);
    const parts = diff.split(/^(?=diff --(?:git|cc|combined) )/m);
    const files = parts.filter((part) => part.startsWith("diff --"));
    const message = parts[0]?.startsWith("diff --") ? "" : parts[0] ?? ""; // of the commit
    const kept = files.filter((file) => {
      const names = /^diff --(?:git "?a\/(.*?)"? "?b\/(.*?)"?|(?:cc|combined) (.*))$/m.exec(file);
      return names && !names.slice(1).some((n) => n && (isSecret(n) || n.startsWith(`${GUIDE_FOLDER}/`))) && !hasPrivateKey(file);
    });
    const hidden = files.length > kept.length ? `\n(${files.length - kept.length} file(s) that may hold secrets are not shown)` : "";
    return `${message}${kept.join("")}${hidden}`.trim() || "There are no changes.";
  }
}

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { decode } from "./encoding";
import { t } from "./i18n";

/** Same limits as the Visual Studio client and the server. */
export const MAX_FILES = 60;
export const MAX_FILE_BYTES = 400_000;
export const MAX_CONTEXT_CHARS = 380_000;

/** Where the project guide is kept, in the repository (see projectGuide.ts). */
export const GUIDE_FOLDER = ".patogramer";

/** The Git root above `start`, or `fallback` (the VS Code workspace folder) if there is none. */
export function findRoot(start: string, fallback?: string): string {
  let dir = fs.existsSync(start) && fs.statSync(start).isDirectory() ? start : path.dirname(path.resolve(start));
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return fallback ?? (fs.statSync(start).isDirectory() ? start : path.dirname(path.resolve(start)));
    }
    dir = parent;
  }
}

const caseInsensitive = process.platform === "win32" || process.platform === "darwin";

function sameOrInside(root: string, full: string): boolean {
  const relative = path.relative(root, full);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The path as the server sees it: relative to the root, with '/'. */
export function toRelative(root: string, fullPath: string): string {
  const relative = path.relative(path.resolve(root), path.resolve(fullPath));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(t("{0} is outside the project folder {1}.", fullPath, root));
  }
  return relative.split(path.sep).join("/");
}

/**
 * The full path for a path the model proposed. Refuses anything outside the root, inside .git, or
 * reached through a link, whatever the server let through.
 */
export function toFull(root: string, relative: string): string {
  if (!relative?.trim() || path.isAbsolute(relative) || relative.includes(":") || relative.startsWith("/") || relative.startsWith("\\")) {
    throw new Error(t("\"{0}\" is not a relative path.", relative));
  }
  const parts = relative.replace(/\\/g, "/").split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.toLowerCase() === ".git")) {
    throw new Error(t("\"{0}\" is not allowed.", relative));
  }
  const fullRoot = path.resolve(root);
  const full = path.resolve(fullRoot, ...parts);
  if (!sameOrInside(fullRoot, full) || full === fullRoot) {
    throw new Error(t("\"{0}\" is outside the project folder.", relative));
  }
  for (let dir = path.dirname(full); sameOrInside(fullRoot, dir) && dir !== fullRoot; dir = path.dirname(dir)) {
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) {
      throw new Error(t("\"{0}\" goes through a link; change it by hand.", relative));
    }
  }
  if (fs.existsSync(full) && fs.lstatSync(full).isSymbolicLink()) {
    throw new Error(t("\"{0}\" is a link; change it by hand.", relative));
  }
  return full;
}

export function samePath(a: string, b: string): boolean {
  return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Paths that deserve a second look: secrets (before sending them) and CI or build files (before changing them). */
export function isSensitive(relative: string): boolean {
  const lower = relative.toLowerCase().replace(/\\/g, "/");
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  return (
    lower.startsWith(".github/") ||
    lower.startsWith(".vscode/") ||
    name.startsWith(".env") ||
    ["nuget.config", "directory.build.props", "directory.build.targets", "global.json", ".npmrc", "package.json"].includes(name) ||
    /\.(pfx|snk|pem|key|p12)$/.test(name) ||
    name.includes("secret") ||
    name.startsWith("appsettings") ||
    name.startsWith("id_rsa") ||
    name.startsWith("id_ed25519")
  );
}

/** Files that probably hold secrets: never sent without asking. */
export function mayHoldSecrets(relative: string): boolean {
  const name = relative.toLowerCase().replace(/\\/g, "/").split("/").pop() ?? "";
  return (
    name.startsWith(".env") ||
    name.includes("secret") ||
    name === ".npmrc" ||
    /\.(pfx|snk|pem|key|p12)$/.test(name) ||
    name.startsWith("id_rsa") ||
    name.startsWith("id_ed25519") ||
    /^appsettings\..*\.json$/.test(name)
  );
}

export function normalize(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function hash(text: string): string {
  return createHash("sha256").update(normalize(text), "utf8").digest("hex");
}

/** Gives `text` (always '\n' from the server) the line endings of `like` (or `fallback` for a new file). */
export function matchLineEndings(text: string, like: string | undefined, fallback: "\n" | "\r\n" = process.platform === "win32" ? "\r\n" : "\n"): string {
  const normalized = normalize(text);
  const crlf = like === undefined ? fallback === "\r\n" : like.includes("\r\n");
  return crlf ? normalized.replace(/\n/g, "\r\n") : normalized;
}

/** The text of a file, whether it is in UTF-8 or in the old encoding of Windows. Undefined: there is none, or it is not text. */
export function readText(fullPath: string): string | undefined {
  try {
    return decode(fs.readFileSync(fullPath))?.text;
  } catch {
    return undefined;
  }
}

/** Looks like a text file worth sending (not a binary or a huge generated file). */
export function isTextFile(fullPath: string, maxBytes = MAX_FILE_BYTES): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.size > maxBytes) {
    return false;
  }
  const buffer = Buffer.alloc(Math.min(8000, stat.size));
  const handle = fs.openSync(fullPath, "r");
  try {
    const read = fs.readSync(handle, buffer, 0, buffer.length, 0);
    return !buffer.subarray(0, read).includes(0);
  } finally {
    fs.closeSync(handle);
  }
}

/** A new file as a unified diff (for untracked files in a review). */
export function newFileDiff(relative: string, content: string): string {
  const lines = normalize(content).replace(/\n+$/, "").split("\n");
  return `diff --git a/${relative} b/${relative}\nnew file\n--- /dev/null\n+++ b/${relative}\n@@ -0,0 +1,${lines.length} @@\n` +
    lines.map((l) => `+${l}\n`).join("");
}

/** Runs git and gives what it prints. `fine` are the exit codes, besides 0, that are not a failure. */
export async function git(root: string, args: string[], signal?: AbortSignal, fine: number[] = []): Promise<string> {
  return (await gitBytes(root, args, signal, fine)).toString("utf8");
}

/** What Git answers, as it is: the content of files that may not be in UTF-8. */
export function gitBytes(root: string, args: string[], signal?: AbortSignal, fine: number[] = []): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-c", "core.quotepath=off", ...args], { cwd: root, maxBuffer: 64 * 1024 * 1024, signal, windowsHide: true, encoding: "buffer" }, (error, stdout, stderr) => {
      if (error && !fine.includes(Number(error.code))) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        reject(new Error(missing ? t("Git is not installed or not on the PATH.") : `git ${args[0]}: ${(stderr.toString("utf8") || error.message).trim()}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

/** The uncommitted changes (staged and not), plus new files not ignored by Git, as one unified diff. Without the project guide: it is not code to review. */
const projectNames = new Map<string, Promise<string>>();

/** What the project is called, the same on every computer: its repository's name, or else its folder's. */
export function projectName(root: string): Promise<string> {
  let name = projectNames.get(root);
  if (!name) {
    name = git(root, ["config", "--get", "remote.origin.url"]).catch(() => "").then((url) => url.trim().replace(/[\\/]+$/, "").replace(/\.git$/, "").split(/[\\/:]/).pop() || path.basename(root));
    projectNames.set(root, name);
  }
  return name;
}

export async function gitDiff(root: string, maxChars = MAX_CONTEXT_CHARS, signal?: AbortSignal): Promise<string> {
  let diff = await git(root, ["diff", "HEAD", "--no-color", "--no-ext-diff", "--find-renames", "--", ".", `:(exclude)${GUIDE_FOLDER}`], signal);
  const untracked = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"], signal);
  for (const relative of untracked.split("\0").filter(Boolean)) {
    const full = path.join(root, relative);
    if (diff.length < maxChars && !relative.startsWith(`${GUIDE_FOLDER}/`) && !mayHoldSecrets(relative) && isTextFile(full)) {
      diff += newFileDiff(relative, readText(full) ?? "");
    }
  }
  if (diff.length > maxChars) {
    throw new Error(t("The changes are too large to review at once ({0} characters); commit part of them first.", diff.length));
  }
  return diff;
}

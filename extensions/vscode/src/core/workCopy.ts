// The separate copy of a project where the agent works, so nothing touches the developer's files until they
// accept the result. It has a Git repository of its own, with no history and no remote: comparing with its first
// commit says what the agent changed, and there is nowhere to push.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { t } from "./i18n";
import type { ChangeAction, SourceFile } from "./models";
import { hasGit, repositoryFiles } from "./repository";
import { CancelledError } from "./serverClient";
import { GUIDE_FOLDER, git, isTextFile, matchLineEndings, normalize, toFull } from "./workspace";

const PREFIX = "patogramer-";
/** Installed dependencies: Git ignores them, but the tests need them. They are linked, not copied. */
const DEPENDENCIES = new Set(["node_modules", ".venv", "venv", "vendor", "packages"]);
const MAX_COPY_BYTES = 2_000_000_000;
const MAX_COPY_FILES = 100_000;
const AT_ONCE = 32;
const LEFTOVER_MS = 24 * 3600_000;
const RETRY_MS = 15_000;
/** Settings files with secrets that somebody forgot to ignore. Examples of them are fine. */
const ENV_FILE = /(^|\/)\.env(?!.*(example|sample|template))[^/]*$/i;

/** So the copy behaves the same whatever the developer's own Git settings are. */
const GIT_SETTINGS = {
  "core.autocrlf": "false", "core.safecrlf": "false", "core.longpaths": "true", "core.fsmonitor": "false", "core.hooksPath": ".git/no-hooks",
  "commit.gpgsign": "false", "user.name": "Patogramer", "user.email": "patogramer@localhost",
  "filter.lfs.clean": "", "filter.lfs.smudge": "", "filter.lfs.process": "", "filter.lfs.required": "false",
};

export interface WorkChange {
  path: string;
  action: ChangeAction;
  /** The file when the copy was made, and now. With '\n', without a byte order mark. */
  before: string | undefined;
  after: string | undefined;
}

const plain = (text: string) => normalize(text).replace(/^\uFEFF/, "");

export class WorkCopy {
  private base = "";
  /** The dependencies linked into the copy, relative to it. */
  readonly linked: string[] = [];

  private constructor(readonly root: string, readonly folder: string) {}

  /**
   * Copies the project as the developer has it now. `unsaved` are open files with changes; `proposed`, changes still
   * to be decided, that the agent starts from (undefined content: deleted).
   */
  static async create(root: string, unsaved: SourceFile[], proposed: Array<{ path: string; content: string | undefined }>, signal?: AbortSignal, parent = os.tmpdir()): Promise<WorkCopy> {
    removeLeftovers(parent);
    const files = (await repositoryFiles(root, signal)).filter((f) => !ENV_FILE.test(f.path));
    if (files.length > MAX_COPY_FILES || files.reduce((sum, f) => sum + f.size, 0) > MAX_COPY_BYTES) {
      throw new Error(t("The project is too large for the agent: it works in a copy of it."));
    }
    const copy = new WorkCopy(root, fs.realpathSync.native(fs.mkdtempSync(path.join(parent, PREFIX))));
    try {
      for (let i = 0; i < files.length; i += AT_ONCE) {
        if (signal?.aborted) {
          throw new CancelledError();
        }
        await Promise.all(files.slice(i, i + AT_ONCE).map(async (file) => {
          const target = path.join(copy.folder, file.path);
          await fs.promises.mkdir(path.dirname(target), { recursive: true });
          await fs.promises.copyFile(path.join(root, file.path), target, fs.constants.COPYFILE_FICLONE);
        }));
      }
      const copied = new Set(files.map((f) => f.path));
      for (const file of unsaved.filter((f) => copied.has(f.path))) {
        copy.write(file.path, file.content);
      }
      await copy.linkDependencies(signal);
      await git(copy.folder, ["init", "-q", "--template="], signal);
      for (const [name, value] of Object.entries(GIT_SETTINGS)) {
        await git(copy.folder, ["config", name, value], signal);
      }
      copy.ignore();
      await git(copy.folder, ["add", "-A"], signal);
      await git(copy.folder, ["commit", "-q", "--allow-empty", "--no-verify", "-m", "The project as it was"], signal);
      copy.base = (await git(copy.folder, ["rev-parse", "HEAD"], signal)).trim();
      for (const { path: name, content } of proposed) {
        if (content === undefined) {
          copy.remove(name);
        } else {
          copy.write(name, content);
        }
      }
      return copy;
    } catch (error) {
      copy.dispose();
      throw signal?.aborted ? new CancelledError() : error;
    }
  }

  /** What Git ignores here: the same as in the project, and the links (a pattern ending in "/" does not match them). */
  private ignore(): void {
    const own = path.join(this.root, ".git", "info", "exclude");
    const lines = fs.existsSync(own) ? [fs.readFileSync(own, "utf8")] : [];
    fs.mkdirSync(path.join(this.folder, ".git", "info"), { recursive: true });
    fs.writeFileSync(path.join(this.folder, ".git", "info", "exclude"), [...lines, ...this.linked.map((l) => `/${l}`)].join("\n") + "\n");
  }

  private async linkDependencies(signal?: AbortSignal): Promise<void> {
    const found = hasGit(this.root)
      ? (await git(this.root, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], signal)).split("\0").filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1))
      : fs.readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    for (const relative of found.filter((p) => DEPENDENCIES.has(p.split("/").pop()!.toLowerCase()))) {
      const target = path.join(this.folder, relative);
      if (!fs.existsSync(target) && !relative.split("/").slice(0, -1).some((part) => DEPENDENCIES.has(part))) {
        this.linkTree(path.join(this.root, relative), target);
        this.linked.push(relative);
      }
    }
  }

  /** Links a folder. In a monorepo node_modules has links to the project's own packages: those go to the copy. */
  private linkTree(source: string, target: string): void {
    const entries = fs.readdirSync(source, { withFileTypes: true });
    const own = (entry: fs.Dirent, folder: string) => {
      if (!entry.isSymbolicLink()) {
        return undefined;
      }
      const real = realPath(path.join(folder, entry.name));
      const relative = real && path.relative(fs.realpathSync.native(this.root), real);
      return relative && !relative.startsWith("..") && !path.isAbsolute(relative) && !relative.split(path.sep).includes("node_modules") ? path.join(this.folder, relative) : undefined;
    };
    const scopes = entries.filter((e) => e.isDirectory() && e.name.startsWith("@"));
    const mixed = (folder: string, list: fs.Dirent[]) => list.some((e) => own(e, folder));
    const mixedScopes = scopes.filter((s) => mixed(path.join(source, s.name), fs.readdirSync(path.join(source, s.name), { withFileTypes: true })));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!mixed(source, entries) && !mixedScopes.length) {
      fs.symlinkSync(source, target, "junction");
      return;
    }
    fs.mkdirSync(target);
    for (const entry of entries) {
      const from = path.join(source, entry.name);
      const to = path.join(target, entry.name);
      if (mixedScopes.includes(entry)) {
        this.linkTree(from, to);
      } else if (entry.isDirectory() || entry.isSymbolicLink()) {
        fs.symlinkSync(own(entry, source) ?? from, to, "junction");
      } else {
        fs.copyFileSync(from, to);
      }
    }
  }

  /** For Python: an environment that points at the project's source has to see the copy's instead. */
  get environment(): Record<string, string> {
    const places = this.linked.filter((l) => /(^|\/)\.?venv$/.test(l)).flatMap((l) => {
      const project = path.join(this.folder, path.dirname(l));
      return [path.join(project, "src"), project].filter((p) => fs.existsSync(p));
    });
    return places.length ? { PYTHONPATH: [...places, process.env.PYTHONPATH ?? ""].filter(Boolean).join(path.delimiter) } : {};
  }

  full(relative: string): string {
    if (relative.toLowerCase().startsWith(`${GUIDE_FOLDER}/`)) {
      throw new Error(t("\"{0}\" is not allowed.", relative));
    }
    return toFull(this.folder, relative);
  }

  /** The text of a file, or undefined if there is none. Throws if it is not text it can write back the same. */
  read(relative: string): string | undefined {
    const full = this.full(relative);
    if (!fs.existsSync(full)) {
      return undefined;
    }
    const raw = isTextFile(full) ? fs.readFileSync(full) : undefined;
    const text = raw?.toString("utf8");
    if (!raw || !Buffer.from(text!, "utf8").equals(raw)) {
      throw new Error(t("{0} is not a UTF-8 text file, or it is too large.", relative));
    }
    return text;
  }

  /** Writes a file with the line endings it had, or those of the project. */
  write(relative: string, content: string): void {
    const full = this.full(relative);
    const before = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : undefined;
    const mark = before?.startsWith("\uFEFF") && !content.startsWith("\uFEFF") ? "\uFEFF" : "";
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, mark + matchLineEndings(content, before, "\n"));
  }

  remove(relative: string): void {
    fs.rmSync(this.full(relative), { force: true });
  }

  /** Identifies what the copy has now: it is the same while nothing changes. */
  async state(): Promise<string> {
    await git(this.folder, ["add", "-A"]);
    return (await git(this.folder, ["write-tree"])).trim();
  }

  /** What is different from the project as it was. `skipped` are files that cannot be shown: binary, very large or with secrets. */
  async changes(): Promise<{ changes: WorkChange[]; skipped: string[] }> {
    await git(this.folder, ["add", "-A"]);
    const fields = (await git(this.folder, ["diff", "--cached", "--name-status", "--no-renames", "-z", this.base])).split("\0").filter(Boolean);
    const changes: WorkChange[] = [];
    const skipped: string[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const name = fields[i + 1];
      const deleted = fields[i] === "D";
      if (name.startsWith(`${GUIDE_FOLDER}/`)) {
        continue;
      }
      const before = fields[i] === "A" ? undefined : await git(this.folder, ["cat-file", "blob", `${this.base}:${name}`]);
      if (ENV_FILE.test(name) || before?.includes("\0") || (!deleted && !isTextFile(path.join(this.folder, name)))) {
        skipped.push(name);
        continue;
      }
      const after = deleted ? undefined : plain(fs.readFileSync(path.join(this.folder, name), "utf8"));
      if (before === undefined || after === undefined || plain(before) !== after) {
        changes.push({ path: name, action: deleted ? "delete" : before === undefined ? "create" : "modify", before: before === undefined ? undefined : plain(before), after });
      }
    }
    return { changes, skipped };
  }

  /** Deletes the copy. The links first, so what they point at is never at risk. */
  dispose(): void {
    removeCopy(this.folder);
  }
}

/**
 * The developer changed a file while the agent worked: both changes together, or undefined if they touch the same
 * lines.
 */
export async function mergeChanges(current: string, before: string, after: string): Promise<string | undefined> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-merge-"));
  try {
    const names = Object.entries({ current, before, after }).map(([name, content]) => {
      fs.writeFileSync(path.join(folder, name), plain(content));
      return name;
    });
    return await git(folder, ["merge-file", "-p", "-q", ...names]).catch(() => undefined);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function realPath(full: string): string | undefined {
  try {
    return fs.realpathSync.native(full);
  } catch {
    return undefined; // a broken link
  }
}

function removeCopy(folder: string, triesLeft = 3): void {
  try {
    prepareToRemove(folder);
    fs.rmSync(folder, { recursive: true, force: true });
  } catch {
    // A program still has something open: later, and if not, when another task starts after a day.
    if (triesLeft > 0 && fs.existsSync(folder)) {
      setTimeout(() => removeCopy(folder, triesLeft - 1), RETRY_MS).unref();
    }
  }
}

/** Takes out the links, and makes writable what Git leaves read only: on Windows it cannot be deleted otherwise. */
function prepareToRemove(folder: string): void {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isSymbolicLink()) {
      fs.unlinkSync(full);
    } else if (entry.isDirectory()) {
      prepareToRemove(full);
    } else if (process.platform === "win32") {
      fs.chmodSync(full, 0o666);
    }
  }
}

/** Copies left behind when VS Code was closed in the middle of a task. */
function removeLeftovers(parent: string): void {
  for (const name of fs.readdirSync(parent).filter((n) => n.startsWith(PREFIX))) {
    const full = path.join(parent, name);
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (stat?.isDirectory() && Date.now() - stat.mtimeMs > LEFTOVER_MS) {
      removeCopy(full);
    }
  }
}

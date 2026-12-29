import { ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { CancelledError } from "./serverClient";

/** Keeps the end of a command's output (where the errors usually are). */
export const MAX_CHECK_OUTPUT = 12_000;

/** While it runs, only the last lines are shown, a few times a second. */
const MAX_LIVE_OUTPUT = 3000;
const LIVE_MS = 200;

const has = (root: string, name: string) => fs.existsSync(path.join(root, name));

function list(root: string): string[] {
  try {
    return fs.readdirSync(root);
  } catch {
    return [];
  }
}

/**
 * The command that checks the project: its tests if it has them, else its build. Undefined when
 * nothing is recognized (then the setting devfactory.checkCommand says what to run).
 */
export function detectCheckCommand(root: string, windows = process.platform === "win32"): string | undefined {
  if (has(root, "package.json")) {
    try {
      const scripts = (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
      if (scripts.test && !/no test specified/.test(scripts.test)) {
        return "npm test";
      }
      if (scripts.build) {
        return "npm run build";
      }
    } catch {
      // a broken package.json: look further
    }
  }
  const entries = list(root);
  const dotnet = entries.filter((e) => /\.(sln|slnx|csproj|fsproj|vbproj)$/i.test(e));
  if (dotnet.length) {
    const tests = entries.some((e) => /test/i.test(e) && fs.existsSync(path.join(root, e)) && fs.statSync(path.join(root, e)).isDirectory())
      || dotnet.some((e) => /test/i.test(e));
    return tests ? "dotnet test" : "dotnet build";
  }
  if (["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini"].some((f) => has(root, f)) || has(root, "tests") && entries.some((e) => e.endsWith(".py"))) {
    return "python -m pytest -q";
  }
  if (has(root, "go.mod")) {
    return "go test ./...";
  }
  if (has(root, "Cargo.toml")) {
    return "cargo test";
  }
  if (has(root, "pom.xml")) {
    return "mvn -q test";
  }
  if (has(root, "build.gradle") || has(root, "build.gradle.kts")) {
    return windows && has(root, "gradlew.bat") ? "gradlew.bat test" : has(root, "gradlew") ? "./gradlew test" : "gradle test";
  }
  return undefined;
}

/** What checks one of the projects of a repository. `folder`: where it is, "" for the repository itself. */
export interface ProjectPart {
  folder: string;
  command: string;
}

/** Projects in these folders are not the developer's, or are only there as an example. */
const NOT_PROJECTS = /^(\..*|node_modules|vendor|venv|bin|obj|out|dist|build|target|tests?|fixtures|examples?|samples?|docs?)$/i;
const MAX_DEPTH = 2;
const MAX_PARTS = 6;

/** The projects of a repository that can be checked: the one at its root or, if there is none, those in its folders. */
export function findChecks(root: string, windows = process.platform === "win32"): ProjectPart[] {
  const parts: ProjectPart[] = [];
  const look = (folder: string, depth: number) => {
    const full = path.join(root, folder);
    const command = detectCheckCommand(full, windows);
    if (command) {
      parts.push({ folder, command });
    } else if (depth < MAX_DEPTH) {
      for (const name of folders(full).filter((n) => !NOT_PROJECTS.test(n)).sort()) {
        look(folder ? `${folder}/${name}` : name, depth + 1);
      }
    }
  };
  look("", 0);
  return parts.slice(0, MAX_PARTS);
}

function folders(root: string): string[] {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

const isIn = (file: string, { folder }: ProjectPart) => !folder || file.toLowerCase().startsWith(`${folder.toLowerCase()}/`);

/** The projects that some files belong to, or all of them if they belong to none. */
export function partsWith(parts: ProjectPart[], files: string[]): ProjectPart[] {
  const own = parts.filter((part) => files.some((file) => isIn(file, part)));
  return own.length ? own : parts;
}

/** Some of the files, as seen from the folder of a project. */
export const filesIn = (files: string[], part: ProjectPart): string[] => files.filter((file) => isIn(file, part)).map((file) => (part.folder ? file.slice(part.folder.length + 1) : file));

/** One command for several projects, that starts at the root of the repository. */
export function joinChecks(parts: ProjectPart[]): string | undefined {
  let at = "";
  const steps = parts.map(({ folder, command }) => {
    const way = path.posix.relative(`/${at}`, `/${folder}`);
    at = folder;
    return way ? `cd ${/^[\w./-]+$/.test(way) ? way : `"${way}"`} && ${command}` : command;
  });
  return steps.join(" && ") || undefined;
}

export interface CheckResult {
  command: string;
  exitCode: number;
  /** The end of stdout and stderr together, without terminal colors. */
  output: string;
}

/** Removes terminal colors and cursor codes. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g, "").replace(/\r(?!\n)/g, "\n");
}

/** Keeps the last `max` characters, cut at a line. */
export function tail(text: string, max = MAX_CHECK_OUTPUT): string {
  if (text.length <= max) {
    return text;
  }
  const cut = text.slice(-max);
  const newline = cut.indexOf("\n");
  return "…\n" + (newline >= 0 && newline < 200 ? cut.slice(newline + 1) : cut);
}

/** Something running through the shell, with all it starts. */
export interface Program {
  onOutput(listener: (text: string) => void): void;
  /** Its exit code. It fails if it could not even start. */
  ended: Promise<number>;
  stop(): void;
}

/** Starts a command somewhere. `port`: where it will listen, if it is an application to call. */
export type StartProgram = (command: string, cwd: string, env: NodeJS.ProcessEnv, port?: number) => Program;

export const startProgram: StartProgram = (command, cwd, env) => run(command, undefined, cwd, env);

/** Without `args`, `program` is a command for the shell. */
export function run(program: string, args: string[] | undefined, cwd: string, env: NodeJS.ProcessEnv): Program {
  const windows = process.platform === "win32";
  const child: ChildProcess = spawn(program, args ?? [], {
    cwd, shell: !args, windowsHide: true, env: { ...env, FORCE_COLOR: "0", NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"], // nobody can answer it: it must not wait
    detached: !windows, // a group of its own, to stop all it starts
  });
  const ended = new Promise<number>((resolve, reject) => {
    child.on("error", reject).on("close", (code) => resolve(code ?? 1));
  });
  ended.catch(() => undefined); // told to whoever waits for it
  return {
    ended,
    onOutput: (listener) => [child.stdout, child.stderr].forEach((stream) => stream?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")))),
    stop: () => {
      if (windows && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      } else if (child.pid) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          // it has just ended
        }
      }
    },
  };
}

/** Runs the check in the project's folder, through the shell. Cancelling stops it. `onOutput` gets the last lines while it runs. */
export async function runCheck(command: string, cwd: string, signal?: AbortSignal, timeoutMs = 15 * 60_000, env: NodeJS.ProcessEnv = process.env, onOutput?: (output: string) => void, start = startProgram): Promise<CheckResult> {
  let output = "";
  let scheduled: NodeJS.Timeout | undefined;
  const program = start(command, cwd, { ...env, CI: "1" });
  program.onOutput((text) => {
    output = (output + text).slice(-MAX_CHECK_OUTPUT * 4);
    if (onOutput && !scheduled) {
      scheduled = setTimeout(() => {
        scheduled = undefined;
        onOutput(tail(stripAnsi(output), MAX_LIVE_OUTPUT).trim());
      }, LIVE_MS);
    }
  });
  const timer = setTimeout(() => {
    output += `\n[stopped after ${Math.round(timeoutMs / 60_000)} minutes]`;
    program.stop();
  }, timeoutMs);
  const onAbort = () => program.stop();
  signal?.addEventListener("abort", onAbort);
  try {
    const exitCode = await program.ended;
    if (signal?.aborted) {
      throw new CancelledError();
    }
    return { command, exitCode, output: tail(stripAnsi(output)).trim() };
  } finally {
    clearTimeout(scheduled);
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

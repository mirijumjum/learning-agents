import { spawn } from "node:child_process";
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
export function detectCheckCommand(root: string): string | undefined {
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
    return process.platform === "win32" && has(root, "gradlew.bat") ? "gradlew.bat test" : has(root, "gradlew") ? "./gradlew test" : "gradle test";
  }
  return undefined;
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

/** Runs the check in the project's folder, through the shell. Cancelling stops it. `onOutput` gets the last lines while it runs. */
export function runCheck(command: string, cwd: string, signal?: AbortSignal, timeoutMs = 15 * 60_000, env: NodeJS.ProcessEnv = process.env, onOutput?: (output: string) => void): Promise<CheckResult> {
  return new Promise((resolve, reject) => {
    let output = "";
    let scheduled: NodeJS.Timeout | undefined;
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-MAX_CHECK_OUTPUT * 4);
      if (onOutput && !scheduled) {
        scheduled = setTimeout(() => {
          scheduled = undefined;
          onOutput(tail(stripAnsi(output), MAX_LIVE_OUTPUT).trim());
        }, LIVE_MS);
      }
    };
    const windows = process.platform === "win32";
    const child = spawn(command, {
      cwd, shell: true, windowsHide: true, env: { ...env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"], // nobody can answer it: it must not wait
      detached: !windows, // a group of its own, to stop all it starts
    });
    const stop = () => {
      if (windows && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      } else if (child.pid) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          // it has just ended
        }
      }
    };
    const timer = setTimeout(() => {
      output += `\n[stopped after ${Math.round(timeoutMs / 60_000)} minutes]`;
      stop();
    }, timeoutMs);
    const onAbort = () => stop();
    signal?.addEventListener("abort", onAbort);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(scheduled);
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(new CancelledError());
        return;
      }
      resolve({ command, exitCode: code ?? 1, output: tail(stripAnsi(output)).trim() });
    });
  });
}

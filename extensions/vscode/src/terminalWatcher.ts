import * as vscode from "vscode";
import { stripAnsi, tail } from "./core/check";
import type { FailedCommand } from "./core/context";

// The shell integration API (VS Code 1.93+). Declared here so the extension still loads on older versions,
// where this feature is simply off.
interface Execution {
  commandLine: { value: string };
  read(): AsyncIterable<string>;
}
interface StartEvent { execution: Execution }
interface EndEvent { execution: Execution; exitCode: number | undefined }
interface ShellEvents {
  onDidStartTerminalShellExecution?: vscode.Event<StartEvent>;
  onDidEndTerminalShellExecution?: vscode.Event<EndEvent>;
}

/** Stopped with Ctrl+C (Linux and macOS, Windows): the developer wanted it. */
const STOPPED = [130, -1073741510, 3221225786];

/** Remembers the last command that failed in a terminal (needs the terminal's shell integration). */
export class TerminalWatcher implements vscode.Disposable {
  private readonly outputs = new Map<Execution, string>();
  private readonly disposables: vscode.Disposable[] = [];
  last: (FailedCommand & { time: number }) | undefined;
  /** The last command, whether it failed or not. */
  latest: FailedCommand | undefined;
  readonly available: boolean;

  constructor(private readonly onFailure: () => void) {
    const window = vscode.window as unknown as ShellEvents;
    this.available = Boolean(window.onDidStartTerminalShellExecution && window.onDidEndTerminalShellExecution);
    if (!this.available) {
      return;
    }
    this.disposables.push(
      window.onDidStartTerminalShellExecution!((event) => void this.collect(event.execution)),
      window.onDidEndTerminalShellExecution!((event) => this.ended(event)),
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  /** The failure, if it is recent (half an hour). */
  recent(now = Date.now()): (FailedCommand & { time: number }) | undefined {
    return this.last && now - this.last.time < 30 * 60_000 ? this.last : undefined;
  }

  forget(): void {
    this.last = undefined;
  }

  private async collect(execution: Execution): Promise<void> {
    this.outputs.set(execution, "");
    try {
      for await (const data of execution.read()) {
        this.outputs.set(execution, ((this.outputs.get(execution) ?? "") + data).slice(-60_000));
      }
    } catch {
      // the terminal closed
    }
  }

  private ended(event: EndEvent): void {
    // Let the last output arrive before reading it.
    setTimeout(() => {
      const output = this.outputs.get(event.execution) ?? "";
      this.outputs.delete(event.execution);
      const command = event.execution.commandLine.value.trim();
      if (event.exitCode === undefined || !command) {
        return;
      }
      this.latest = { command, exitCode: event.exitCode, output: tail(stripAnsi(output), 6000).trim() };
      if (event.exitCode !== 0 && !STOPPED.includes(event.exitCode)) {
        this.last = { ...this.latest, time: Date.now() };
        this.onFailure();
      }
    }, 150);
  }
}

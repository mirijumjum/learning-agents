// Runs the project's tests or build and shows the result in the chat.
import * as path from "node:path";
import * as vscode from "vscode";
import { detectCheckCommand, runCheck } from "./core/check";
import { t } from "./core/i18n";
import type { PendingChange } from "./core/proposal";
import { samePath } from "./core/workspace";
import type { ContextFiles } from "./contextFiles";
import { Host, settings } from "./host";

export class ProjectCheck {
  constructor(
    private readonly host: Host,
    private readonly context: ContextFiles,
    /** The live proposal: its folder is the one to check, and its files are saved before the check. */
    private readonly proposal: () => { root: string; changes: readonly PendingChange[] } | undefined,
  ) {}

  private root(): string | undefined {
    const start = this.context.startPath();
    return this.proposal()?.root ?? this.context.root ?? (start ? this.context.rootFor(start) : undefined);
  }

  /** The command that checks the project (setting, or found in the repository). */
  command(): string | undefined {
    const root = this.root();
    return root ? settings().checkCommand || detectCheckCommand(root) : undefined;
  }

  /** Saves the files the conversation changed, then runs the check. The result goes to `thread`. */
  async run(thread = this.host.history.current.id): Promise<void> {
    const root = this.root();
    if (!root) {
      this.host.fail(t("Open a folder or a file of the repository first."));
      this.host.notify();
      return;
    }
    const command = this.command();
    if (!command) {
      this.host.fail(t("No tests or build found to run: set the command in the setting devfactory.checkCommand."));
      this.host.notify();
      return;
    }
    const saved: string[] = [];
    for (const change of this.proposal()?.changes ?? []) {
      const document = vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, path.join(root, change.path)));
      if (document?.isDirty && change.status === "applied" && (await document.save())) {
        saved.push(change.path);
      }
    }
    this.host.history.add({ role: "user", mode: "check", text: t("Run the check: {0}", command), files: saved }, new Date(), thread);
    await this.host.withBusy(t("Running {0}…", command), async (signal) => {
      const result = await runCheck(command, root, signal);
      this.host.reply({ role: "assistant", kind: "check", command: result.command, exitCode: result.exitCode, output: result.output });
      this.host.say(result.exitCode === 0 ? t("{0} passes.", command) : t("{0} fails: press Fix it to send the error to the assistant.", command));
    }, thread);
  }
}

// Runs the project's tests or build and shows the result in the chat.
import * as path from "node:path";
import * as vscode from "vscode";
import { type ProjectPart, findChecks, joinChecks, partsWith, runCheck } from "./core/check";
import type { Entry } from "./core/history";
import { t } from "./core/i18n";
import type { PendingChange } from "./core/proposal";
import { samePath } from "./core/workspace";
import type { ContextFiles } from "./contextFiles";
import { Host, settings } from "./host";

/** The panel asks for the command every time it is drawn: the disk is not read each time. */
const FIND_EVERY_MS = 15_000;

export class ProjectCheck {
  private found: { root: string; at: number; parts: ProjectPart[] } | undefined;

  constructor(
    private readonly host: Host,
    private readonly context: ContextFiles,
    /** The live proposal: its folder is the one to check, and its files are saved before the check. */
    private readonly proposal: (thread: string) => { root: string; changes: readonly PendingChange[] } | undefined,
  ) {}

  private root(thread = this.host.history.current.id): string | undefined {
    return this.proposal(thread)?.root ?? this.context.anyRoot;
  }

  /** The command that checks the project: the setting, or what is found for the files that changed or the open one. */
  command(thread = this.host.history.current.id): string | undefined {
    const root = this.root(thread);
    if (!root || settings().checkCommand) {
      return root && settings().checkCommand;
    }
    if (this.found?.root !== root || Date.now() - this.found.at > FIND_EVERY_MS) {
      this.found = { root, at: Date.now(), parts: findChecks(root) };
    }
    const changed = (this.proposal(thread)?.changes ?? []).map((change) => change.path);
    const open = vscode.window.activeTextEditor?.document.uri;
    const active = open?.scheme === "file" ? path.relative(root, open.fsPath).replace(/\\/g, "/") : "";
    return joinChecks(partsWith(this.found.parts, changed.length ? changed : [active]));
  }

  /** Saves the files the conversation changed, then runs the check. The result goes to `thread`. */
  async run(thread = this.host.history.current.id): Promise<void> {
    const root = this.root(thread);
    if (!root) {
      this.host.fail(t("Open a folder or a file of the repository first."));
      this.host.notify();
      return;
    }
    const command = this.command(thread);
    if (!command) {
      this.host.fail(t("No tests or build found to run: set the command in the setting devfactory.checkCommand."));
      this.host.notify();
      return;
    }
    const saved: string[] = [];
    for (const change of this.proposal(thread)?.changes ?? []) {
      const document = vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, path.join(root, change.path)));
      if (document?.isDirty && change.status === "applied" && (await document.save())) {
        saved.push(change.path);
      }
    }
    this.host.history.add({ role: "user", mode: "check", text: t("Run the check: {0}", command), files: saved }, new Date(), thread);
    await this.host.withBusy(t("Running {0}…", command), async (signal, task) => {
      const { history } = this.host;
      const entry = task.reply({ role: "assistant", kind: "check", command, exitCode: 0, output: "", streaming: true });
      try {
        const { exitCode, output } = await runCheck(command, root, signal, undefined, undefined, (soFar) => {
          history.update(entry.id, { output: soFar }, false);
          this.host.notifySoon();
        });
        history.update(entry.id, { exitCode, output, streaming: false } as Partial<Entry>);
        task.say(exitCode === 0 ? t("{0} passes.", command) : t("{0} fails: press Fix it to send the error to the assistant.", command));
      } catch (error) {
        history.removeEntry(entry.id);
        throw error;
      }
    }, thread);
  }
}

// Commit messages and pull request descriptions, written from the changes.
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { COMMIT_PROMPT, DIFF_FILE, PR_PROMPT, branchFiles, cleanAnswer, commitDiff } from "./core/gitText";
import { t } from "./core/i18n";
import { findRoot, projectName, samePath } from "./core/workspace";
import type { ContextFiles } from "./contextFiles";
import type { Host } from "./host";

export class GitWriter {
  constructor(private readonly host: Host, private readonly context: ContextFiles) {}

  private repositoryRoot(): string {
    const start = this.context.activeFile()?.full ?? this.context.root ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const root = start ? (fs.statSync(start).isDirectory() ? findRoot(path.join(start, "x")) : this.context.rootFor(start)) : undefined;
    if (!root || !fs.existsSync(path.join(root, ".git"))) {
      throw new Error(t("Open a file of a Git repository first."));
    }
    return root;
  }

  /** Writes the commit message for the staged changes (or all of them) into the Source Control box. */
  async commitMessage(): Promise<void> {
    const host = this.host;
    host.history.add({ role: "user", mode: "commit", text: t("Write the commit message"), files: [] });
    await host.withBusy(t("Writing the commit message…"), async (signal, task) => {
      const root = this.repositoryRoot();
      const { diff, staged } = await commitDiff(root, signal);
      if (!diff.trim()) {
        throw new Error(t("There are no changes to describe."));
      }
      const client = await host.ensureConnected();
      const { answer, tokens } = await client.ask({ question: COMMIT_PROMPT, files: [{ path: DIFF_FILE, content: diff }], activity: "commit", project: await projectName(root) }, signal);
      const message = cleanAnswer(answer);
      task.spent(tokens);
      task.reply({ role: "assistant", kind: "answer", tokens, text: `${staged ? t("For the staged changes:") : t("For all the uncommitted changes:")}\n\n\`\`\`\n${message}\n\`\`\`` });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const api = vscode.extensions.getExtension<any>("vscode.git")?.exports?.getAPI?.(1);
      // A repository Git has not seen yet (just created, or outside the folders): ask Git to open it.
      const repository =
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        api?.repositories?.find((r: any) => samePath(r.rootUri.fsPath, root)) ??
        (await api?.openRepository?.(vscode.Uri.file(root)).catch(() => undefined)) ??
        api?.repositories?.[0];
      if (repository) {
        repository.inputBox.value = message;
        task.say(t("The message is in the Source Control box: review it and commit."));
        void vscode.commands.executeCommand("workbench.view.scm");
      } else {
        await vscode.env.clipboard.writeText(message);
        task.say(t("The message is copied to the clipboard."));
      }
    });
  }

  /** Writes the pull request description of the current branch against its base, as a new document. */
  async prDescription(): Promise<void> {
    const host = this.host;
    host.history.add({ role: "user", mode: "pr", text: t("Write the pull request description"), files: [] });
    await host.withBusy(t("Writing the pull request description…"), async (signal, task) => {
      const root = this.repositoryRoot();
      let branch: Awaited<ReturnType<typeof branchFiles>>;
      try {
        branch = await branchFiles(root, signal);
      } catch (error) {
        throw new Error((error as Error).message === "NO_BASE" ? t("No base branch found (origin's default branch, main or master).") : (error as Error).message);
      }
      if (!branch.files[0].content.trim()) {
        throw new Error(t("This branch has no changes against {0}.", branch.base));
      }
      const client = await host.ensureConnected();
      const { answer, tokens } = await client.ask({ question: PR_PROMPT, files: branch.files, activity: "pr", project: await projectName(root) }, signal);
      const description = cleanAnswer(answer);
      task.spent(tokens);
      task.reply({ role: "assistant", kind: "answer", tokens, text: description });
      const document = await vscode.workspace.openTextDocument({ language: "markdown", content: description + "\n" });
      await vscode.window.showTextDocument(document, { preview: false });
      task.say(t("Description against {0}, in a new document: copy it into the pull request.", branch.base));
    });
  }
}

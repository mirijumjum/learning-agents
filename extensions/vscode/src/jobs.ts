// Full tasks: long jobs that run on the server; their progress, cancelling and downloading the result.
import * as path from "node:path";
import * as vscode from "vscode";
import type { Entry } from "./core/history";
import { t } from "./core/i18n";
import type { Job, JobSummary } from "./core/models";
import type { DevFactoryApi } from "./core/serverClient";
import type { ContextFiles } from "./contextFiles";
import { Host, Task, describe, settings } from "./host";

export interface JobView {
  id: string;
  status: string;
  text: string;
  progress: string[];
  finished: boolean;
}

export class Jobs implements vscode.Disposable {
  /** The task the chat follows. */
  current: JobView | undefined;
  /** "My tasks", when asked for. */
  list: JobSummary[] | undefined;
  private follow: AbortController | undefined;

  constructor(private readonly host: Host, private readonly context: ContextFiles) {}

  dispose(): void {
    this.follow?.abort();
  }

  stop(): void {
    this.follow?.abort();
  }

  async start(client: DevFactoryApi, prompt: string, task: Task): Promise<void> {
    const job = await client.createJob({ prompt, languages: settings().languages }, task.signal);
    task.reply({ role: "assistant", kind: "job", job: job.id, prompt });
    void this.watch(job.id);
  }

  async watch(id: string): Promise<void> {
    const client = await this.host.ensureConnected();
    this.follow?.abort();
    const follow = new AbortController();
    this.follow = follow;
    this.current = { id, status: "queued", text: t("Queued…"), progress: [], finished: false };
    this.host.notify();
    while (!follow.signal.aborted) {
      let job: Job;
      try {
        job = await client.getJob(id, follow.signal);
      } catch (error) {
        if (!follow.signal.aborted && this.current?.id === id) {
          this.current.text = t("Cannot read the task: {0}", describe(error));
          this.current.finished = true;
          this.host.notify();
        }
        return;
      }
      if (this.current?.id !== id) {
        return;
      }
      this.current.status = job.status;
      this.current.progress = job.progress.map((line) => (line.length > 26 && line[10] === "T" ? `${line.slice(11, 19)} ${line.slice(26)}` : line));
      this.current.text = jobText(job, this.host.isDemo);
      this.current.finished = ["done", "error", "cancelled"].includes(job.status);
      const entry = this.host.history.findJob(id);
      if (entry && entry.status !== job.status) {
        this.host.history.update(entry.id, { status: job.status } as Partial<Entry>);
      }
      this.host.notify();
      if (this.current.finished) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, this.host.isDemo ? 500 : 3000));
    }
  }

  async cancel(): Promise<void> {
    const job = this.current;
    if (job && !job.finished) {
      await (await this.host.ensureConnected()).cancelJob(job.id);
      job.text = t("Cancelling…");
    }
  }

  async download(): Promise<void> {
    const job = this.current;
    if (!job?.finished) {
      return;
    }
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(this.context.root ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "", `devfactory-${job.id}.zip`)),
      filters: { Zip: ["zip"] },
      saveLabel: t("Save the result"),
    });
    if (!target) {
      return;
    }
    await this.host.withBusy(t("Downloading the result…"), async (signal, task) => {
      const bytes = await (await this.host.ensureConnected()).downloadArtifacts(job.id, signal);
      await vscode.workspace.fs.writeFile(target, bytes);
      task.say(t("Saved to {0}.", target.fsPath));
      const reveal = t("Show in folder");
      void vscode.window.showInformationMessage(t("Task result saved to {0}.", target.fsPath), reveal).then((choice) => {
        if (choice) {
          void vscode.commands.executeCommand("revealFileInOS", target);
        }
      });
    });
  }

  async listMine(): Promise<void> {
    await this.host.withBusy(t("Loading your tasks…"), async (signal, task) => {
      const { jobs } = await (await this.host.ensureConnected()).listJobs(signal);
      this.list = jobs.slice(0, 15);
      task.say(jobs.length ? "" : t("You have no tasks on the server."));
    });
  }
}

function jobText(job: Job, demo: boolean): string {
  switch (job.status) {
    case "queued":
      return t("Queued…");
    case "running":
      return demo ? t("Working… (simulated)") : t("Working… (the task goes on on the server even if you close VS Code)");
    case "done": {
      const result = job.result?.status;
      return result === "passed" ? t("Finished: all the tests pass.") : result === "tests_failed" ? t("Finished: some tests fail.") : t("Finished: the tests were not run.");
    }
    case "cancelled":
      return t("Cancelled.");
    default:
      return t("Error: {0}", job.error ?? "?");
  }
}

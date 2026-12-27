// Reading the whole repository from VS Code: the estimate before starting, the progress, and the guide that
// goes with each message afterwards (core/projectGuide does the work).
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Connection } from "./connection";
import type { ContextFiles } from "./contextFiles";
import { duration } from "./core/duration";
import { getLanguage, t } from "./core/i18n";
import {
  Estimate, GuideIndex, Measured, OVERVIEW, Outcome, Plan, Progress, WritePart, estimate, guideText, loadIndex, planReading, readRepository, speedOf,
} from "./core/projectGuide";
import { ApiError, CancelledError, DevFactoryApi } from "./core/serverClient";
import { GUIDE_FOLDER, MAX_CONTEXT_CHARS } from "./core/workspace";
import { Host, describe } from "./host";

const MEASURED_KEY = "devfactory.guideSpeed";
const DEFAULT_READ_CHARS = 60_000;
/** Seconds before trying again when the server is busy or fails for a moment. */
const RETRY_AFTER = [5, 30];
const PASSING = new Set([0, 408, 429, 502, 503, 504]);

export class ProjectGuide {
  /** Send it with the messages. */
  include: boolean;
  private reading = false;
  private cached: { root: string; time: number; index: GuideIndex | undefined } | undefined;

  constructor(
    private readonly host: Host,
    private readonly context: ContextFiles,
    private readonly connection: Connection,
    /** How long and how many tokens each server really took, for the next estimates. */
    private readonly memory: vscode.Memento,
  ) {
    this.include = vscode.workspace.getConfiguration("devfactory").get<boolean>("includeProjectGuide", true);
  }

  private root(): string | undefined {
    const start = this.context.startPath();
    return this.context.root ?? (start ? this.context.rootFor(start) : undefined);
  }

  /** No real model answers: the demo, or a server in demo mode. */
  private get demo(): boolean {
    return this.connection.demo || this.connection.info?.mode === "demo";
  }

  /** The guide of the open repository, if there is one for this mode. The panel asks often: read only when it changes. */
  private index(root = this.root()): GuideIndex | undefined {
    if (!root) {
      return undefined;
    }
    const time = fs.statSync(path.join(root, GUIDE_FOLDER, "index.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (this.cached?.root !== root || this.cached.time !== time) {
      this.cached = { root, time, index: time ? loadIndex(root) : undefined };
    }
    const index = this.cached.index;
    return index?.areas.length && (!index.demo || this.demo) ? index : undefined;
  }

  /** A question can be answered with the guide alone, without any file. */
  get ready(): boolean {
    return this.include && Boolean(this.index());
  }

  /** What the message carries about the project ("" if it has not been read, or it is switched off). */
  textFor(root: string, question: string, sent: string[]): string {
    const index = this.include ? this.index(root) : undefined;
    return index ? guideText(root, index, question, sent) : "";
  }

  /** The panel's view of the guide. */
  view() {
    const index = this.index();
    const updated = index?.updated ? new Date(index.updated) : undefined;
    return {
      exists: Boolean(index),
      updated: updated && !Number.isNaN(updated.getTime()) ? updated.toLocaleDateString(getLanguage()) : "",
      include: this.include,
      reading: this.reading,
    };
  }

  async open(): Promise<void> {
    const root = this.root();
    if (root) {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, OVERVIEW)));
    }
  }

  /** Looks at the repository, says what reading it would cost and, with a yes, reads it. */
  async learn(ask = true): Promise<void> {
    if (this.reading) {
      void vscode.window.showInformationMessage(t("The repository is already being read: see the notification."));
      return;
    }
    const root = this.root();
    if (!root) {
      throw new Error(t("Open a folder or a file of the repository first."));
    }
    const client = await this.host.ensureConnected();
    if (!this.connection.info?.features?.includes("project_guide")) {
      throw new Error(t("This server cannot read whole repositories yet: ask for it to be updated."));
    }
    if (this.demo && loadIndex(root)?.demo === false) {
      throw new Error(t("This repository already has a real guide: the demo does not replace it."));
    }
    const demo = this.demo;
    const speed = speedOf(this.connection.info.mode);
    const measuredKey = [client.baseUrl, this.connection.info.mode, this.connection.who?.models.fast ?? ""].join("|");
    this.reading = true;
    this.host.notify();
    try {
      const readLimit = Math.min(this.connection.info.guide_chars ?? DEFAULT_READ_CHARS, MAX_CONTEXT_CHARS);
      const plan = await this.withProgress(t("Looking at the repository…"), (_report, signal) => planReading(root, { readLimit, demo }, signal));
      if (!plan.files) {
        throw new Error(t("There are no text files to read in {0}.", root));
      }
      if (plan.upToDate) {
        this.offerToOpen(t("The project guide is up to date: nothing has changed since it was written."));
        return;
      }
      const foreseen = estimate(plan, speed, demo ? undefined : this.measured(measuredKey));
      if (ask && !(await this.confirm(plan, foreseen, client.baseUrl))) {
        return;
      }
      const outcome = await this.withProgress(t("Reading the repository"), (report, signal) =>
        readRepository(plan, speed, this.writer(client), (progress) => report(progressText(progress), progress), signal)).then(undefined, keepingWhatWasRead);
      if (!demo) {
        await this.memory.update(MEASURED_KEY, { ...this.memory.get<Record<string, Measured>>(MEASURED_KEY), [measuredKey]: outcome.measured });
      }
      this.offerToOpen(doneText(plan, outcome));
    } catch (error) {
      if (error instanceof CancelledError) {
        void vscode.window.showInformationMessage(t("Reading cancelled. What was already read is saved: the next time it goes on from there."));
      } else {
        throw error;
      }
    } finally {
      this.reading = false;
      this.host.notify();
    }
  }

  private measured(key: string): Measured | undefined {
    return this.memory.get<Record<string, Measured>>(MEASURED_KEY)?.[key];
  }

  private async confirm(plan: Plan, foreseen: Estimate, server: string): Promise<boolean> {
    const start = t("Read it");
    const first = plan.pending.length === plan.areas.length;
    const choice = await vscode.window.showInformationMessage(
      first ? t("Read the whole repository?") : t("Update the project guide?"),
      { modal: true, detail: planText(plan, foreseen, server) },
      start,
    );
    return choice === start;
  }

  /** Asks the server for a part, again after a moment if it was only busy. */
  private writer(client: DevFactoryApi): WritePart {
    return async (request, signal) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await client.writeGuide(request, signal);
        } catch (error) {
          if (!(error instanceof ApiError) || !PASSING.has(error.status) || attempt >= RETRY_AFTER.length) {
            throw error;
          }
          await pause(RETRY_AFTER[attempt] * 1000, signal);
        }
      }
    };
  }

  /** In a notification, so the chat can be used meanwhile. */
  private withProgress<T>(title: string, action: (report: (message: string, progress: Progress) => void, signal: AbortSignal) => Promise<T>): Thenable<T> {
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Patogramer: ${title}`, cancellable: true }, async (bar, token) => {
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      let shown = 0;
      try {
        return await action((message, { done, total }) => {
          const percent = (done / total) * 100;
          bar.report({ message, increment: percent - shown });
          shown = percent;
        }, abort.signal);
      } catch (error) {
        throw abort.signal.aborted ? new CancelledError() : error;
      }
    });
  }

  private offerToOpen(message: string): void {
    const open = t("See the guide");
    void vscode.window.showInformationMessage(message, open).then((choice) => (choice ? this.open() : undefined));
  }
}

/** The error of an unfinished reading, saying that nothing was lost. */
function keepingWhatWasRead(error: unknown): never {
  if (error instanceof CancelledError) {
    throw error;
  }
  const message = t("{0} What was already read is saved: the next time it goes on from there.", describe(error));
  throw error instanceof ApiError ? new ApiError(error.status, message, error.needsSignIn) : new Error(message);
}

const number = (value: number) => Math.round(value).toLocaleString(getLanguage());

/** Two significant figures: more would promise a precision an estimate does not have. */
function about(value: number): string {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, value))) - 1);
  return number(Math.round(value / unit) * unit);
}

/** What will be read and what it takes, before starting. */
export function planText(plan: Plan, foreseen: Estimate, server: string): string {
  const tokens = about(foreseen.tokens);
  const from = duration(foreseen.secondsFrom);
  const to = duration(foreseen.secondsTo);
  const time = from === to ? t("about {0}", to) : t("between {0} and {1}", from, to);
  const { secrets, generated, other } = plan.skipped;
  const left = [
    secrets.length ? t("{0} that may hold secrets ({1})", secrets.length, secrets.slice(0, 4).join(", ") + (secrets.length > 4 ? "…" : "")) : "",
    generated ? t("{0} generated or data files", generated) : "",
    other ? t("{0} binary, empty or very large", other) : "",
  ].filter(Boolean);
  return [
    plan.pending.length === plan.areas.length
      ? t("{0} file(s), in {1} area(s).", number(plan.files), plan.areas.length)
      : t("{0} of {1} area(s) to read: the rest have not changed.", plan.pending.length, plan.areas.length),
    plan.demo
      ? t("Demo mode: it writes example files at once, with no model and 0 tokens. With a real one it would take {0} and about {1} tokens.", time, tokens)
      : [t("Time: {0}.", time), t("Tokens: about {0}.", tokens), foreseen.measured ? t("Worked out from the last reading with this server.") : t("It is the first time with this server: the next estimates will be closer.")].join("\n"),
    left.length ? t("Left out: {0}.", left.join("; ")) : "",
    plan.demo ? "" : t("The code is sent to {0} and to its model.", server),
    t("The notes are saved in the {0} folder of the repository. You can go on working meanwhile, and cancel without losing what was read.", GUIDE_FOLDER),
  ].filter(Boolean).join("\n\n");
}

function progressText({ done, total, tokens, left }: Progress): string {
  const parts = [t("{0} of {1}", done, total)];
  if (left !== undefined && done < total) {
    parts.push(t("{0} left", duration(left)));
  }
  if (tokens) {
    parts.push(t("{0} tokens", number(tokens)));
  }
  return parts.join(" · ");
}

function doneText(plan: Plan, outcome: Outcome): string {
  return plan.demo
    ? t("The example guide is ready: Patogramer sends it with your messages.")
    : t("I have read the repository: {0} and {1} tokens. From now on I know it in every chat.", duration(outcome.seconds), number(outcome.tokens));
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

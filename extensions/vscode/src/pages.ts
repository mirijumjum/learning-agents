// The pages of the panel besides the chat: the rules and commands of the team and the tokens used, that live on the
// server, how the server is doing, what is wrong with the connection and the suggestions while typing (see TypingHelp).
import * as path from "node:path";
import * as vscode from "vscode";
import type { Connection } from "./connection";
import type { ContextFiles } from "./contextFiles";
import type { DiagnosisStep } from "./core/diagnosis";
import { t } from "./core/i18n";
import type { ModelSettings, ServerStatus, TeamItem, UsageReport, WeekSummary } from "./core/models";
import { cleanName, commandsFor, expandCommand } from "./core/team";
import { dayRange, thisMonth, usageCsv, weekEnd } from "./core/usage";
import { projectName } from "./core/workspace";
import { Host, describe, settings } from "./host";

export type PageId = "team" | "usage" | "summary" | "status" | "suggestions" | "connection" | "diagnosis";
const PAGES: readonly string[] = ["team", "usage", "summary", "status", "suggestions", "connection"] satisfies PageId[]; // "diagnosis" opens with diagnose()
const FOR_MANAGERS: readonly PageId[] = ["summary", "status"];

/** What others may have changed on the server is read again after this. */
const FRESH_MS = 60_000;

export class Pages {
  private open: PageId | undefined;
  private loading = false;
  private error = "";
  private items: TeamItem[] = [];
  private readAt = 0;
  private project = "";
  private range = thisMonth();
  /** The managers see everybody's first. */
  private everybody = true;
  private report: UsageReport | undefined;
  /** How many weeks ago is the one of the summary. */
  private weeksAgo = 0;
  private week: WeekSummary | undefined;
  private status: ServerStatus | undefined;
  private model: ModelSettings | undefined;
  /** The models of the server whose address was written, before choosing one. */
  private found: { url: string; models: string[] } | undefined;
  private saved = false;
  private steps: DiagnosisStep[] = [];
  private diagnosing: AbortController | undefined;
  /** The last question to the server: an answer to an earlier one is not shown. */
  private asked = 0;

  constructor(private readonly host: Host, private readonly connection: Connection, private readonly context: ContextFiles) {}

  private has(feature: PageId): boolean {
    return feature === "diagnosis" || feature === "connection" || Boolean(this.connection.info?.features?.includes(feature === "suggestions" ? "complete" : feature)) && (!FOR_MANAGERS.includes(feature) || this.isManager);
  }

  private get isManager(): boolean {
    return Boolean(this.connection.who?.manager);
  }

  /** Another server or another person: nothing of the one before is kept. */
  reset(): void {
    this.items = [];
    this.readAt = 0;
    this.report = undefined;
    this.week = undefined;
    this.status = undefined;
    this.asked++;
    this.loading = false;
    this.model = undefined;
    this.found = undefined;
    if (this.open === "connection") {
      void this.load(() => this.readModel()); // it stays: it is where the connection is changed
    } else if (this.open === "diagnosis") {
      void this.refreshCommands(); // it stays: it may say why there is no connection
    } else if (this.open && this.connection.client && this.has(this.open)) {
      void this.show(this.open);
    } else {
      this.open = undefined;
      void this.refreshCommands();
    }
  }

  async show(page: string): Promise<void> {
    this.diagnosing?.abort();
    this.open = PAGES.includes(page) ? (page as PageId) : undefined;
    this.error = "";
    this.saved = false;
    this.found = undefined;
    if (this.open) {
      await this.load(() => this.read());
    } else {
      this.host.notify();
    }
  }

  private async read(): Promise<void> {
    switch (this.open) {
      case "team":
        return this.readTeam();
      case "summary":
        return this.readWeek();
      case "status":
        return this.readStatus();
      case "usage":
        return this.readUsage();
      case "connection":
        return this.readModel();
    }
  }

  /** Runs something of the open page: what goes wrong is said there. */
  private async load(action: () => Promise<void>): Promise<boolean> {
    this.loading = true;
    this.error = "";
    this.host.notify();
    try {
      await action();
      return true;
    } catch (error) {
      this.error = describe(error);
      return false;
    } finally {
      this.loading = false;
      this.host.notify();
    }
  }

  // --- Rules and commands ------------------------------------------------------------------------
  private async readTeam(): Promise<void> {
    const client = await this.host.ensureConnected();
    const { items } = await client.team();
    this.items = items;
    this.readAt = Date.now();
    const root = this.context.anyRoot;
    this.project = root ? await projectName(root) : "";
  }

  /** The commands to suggest, read again now and then. It never bothers with an error: there is just nothing to suggest. */
  async refreshCommands(): Promise<void> {
    if (this.has("team") && this.connection.who && Date.now() - this.readAt > FRESH_MS) {
      this.readAt = Date.now();
      await this.readTeam().catch(() => undefined);
      this.host.notify();
    }
  }

  /** The message that "/name ..." stands for, or undefined if it is not a command of the team. */
  async command(text: string): Promise<{ mode: string; text: string } | undefined> {
    await this.refreshCommands();
    return expandCommand(text, commandsFor(this.items, this.project));
  }

  /** Returns true if it was saved. */
  async save(item: { kind: string; name: string; text: string; mode: string; here: boolean }, isNew: boolean): Promise<boolean> {
    const name = isNew ? cleanName(item.name) : item.name;
    return this.load(async () => {
      if (!name || !item.text.trim()) {
        throw new Error(t("Write a name and a text."));
      }
      if (item.here && !this.project) {
        throw new Error(t("Open a folder or a file of the repository first."));
      }
      const kind = item.kind === "command" ? "command" : "rule";
      // Changing the text of one of another project does not move it to this one.
      const before = isNew ? undefined : this.items.find((i) => i.kind === kind && i.name === name);
      const project = item.here ? before?.project || this.project : "";
      const client = await this.host.ensureConnected();
      await client.saveTeamItem({ kind, name, text: item.text.trim(), project, mode: kind === "command" ? item.mode : "" }, isNew);
      await this.readTeam();
    });
  }

  async remove(kind: string, name: string): Promise<void> {
    const yes = t("Delete");
    const question = kind === "command" ? t("Delete the command /{0}?", name) : t("Delete the rule {0}?", name);
    if ((await vscode.window.showWarningMessage(question, { modal: true, detail: t("It is deleted for the whole team.") }, yes)) === yes) {
      await this.load(async () => {
        await (await this.host.ensureConnected()).deleteTeamItem(kind, name);
        await this.readTeam();
      });
    }
  }

  // --- Usage -------------------------------------------------------------------------------------
  private async readUsage(): Promise<void> {
    const asked = ++this.asked;
    const client = await this.host.ensureConnected();
    const report = await client.usage(this.range.from, this.range.to, this.everybody && this.isManager);
    if (asked === this.asked) {
      this.report = report;
    }
  }

  async setUsage(from: string, to: string, everybody: boolean): Promise<void> {
    this.range = dayRange(from, to) ?? this.range;
    this.everybody = everybody;
    await this.load(() => this.readUsage());
  }

  private async readWeek(): Promise<void> {
    const asked = ++this.asked;
    const week = await (await this.host.ensureConnected()).weekSummary(weekEnd(this.weeksAgo));
    if (asked === this.asked) {
      this.week = week;
    }
  }

  /** The week of the summary, by how many weeks ago it is. */
  async setWeek(weeksAgo: number): Promise<void> {
    this.weeksAgo = Number.isInteger(weeksAgo) ? Math.min(100, Math.max(0, weeksAgo)) : 0;
    await this.load(() => this.readWeek());
  }

  /** The tokens a month of a person, or of everybody without a name. Null takes the limit away. */
  async setLimit(user: string, tokens: number | null): Promise<void> {
    await this.load(async () => {
      if (tokens !== null && !(Number.isInteger(tokens) && tokens >= 0)) {
        throw new Error(t("Write a whole number of tokens."));
      }
      await (await this.host.ensureConnected()).setLimit(user || undefined, tokens);
      await this.readUsage();
    });
  }

  async saveUsage(): Promise<void> {
    const { report } = this;
    if (!report?.users) {
      return;
    }
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(folder, `patogramer-${report.from}-${report.to}.csv`)), filters: { CSV: ["csv"] },
    });
    if (target) {
      await this.load(async () => {
        await vscode.workspace.fs.writeFile(target, Buffer.from(`\ufeff${usageCsv(report)}`)); // the mark tells Excel that it is UTF-8
      });
    }
  }

  // --- The server --------------------------------------------------------------------------------
  private async readStatus(): Promise<void> {
    const asked = ++this.asked;
    const status = await (await this.host.ensureConnected()).serverStatus();
    if (asked === this.asked) {
      this.status = status;
    }
  }

  /** The model can be changed from here: the server is of this computer alone. */
  private get choosesModel(): boolean {
    return Boolean(this.connection.info?.features?.includes("model_settings"));
  }

  private async readModel(): Promise<void> {
    const { client } = this.connection; // it does not connect: the page is also for when that fails
    const model = client && this.choosesModel ? await client.modelSettings() : undefined;
    if (client === this.connection.client) {
      this.model = model;
    }
  }

  async setServer(address: string): Promise<void> {
    this.saved = false;
    await this.load(() => this.connection.setServer(address));
  }

  async findModels(url: string): Promise<void> {
    this.saved = false;
    await this.load(async () => {
      this.found = await (await this.host.ensureConnected()).findModels(url);
    });
  }

  async saveModel(url: string, strong: string, fast: string): Promise<void> {
    this.saved = await this.load(async () => {
      await (await this.host.ensureConnected()).saveModel(url, strong, fast);
      await this.connection.connect(true); // what the server can do depends on the model
    });
    this.host.notify();
  }

  /** Looks at the connection step by step, and shows it. If it works after all, it connects. */
  async diagnose(): Promise<void> {
    this.diagnosing?.abort();
    const { signal } = (this.diagnosing = new AbortController());
    this.open = "diagnosis";
    this.error = "";
    try {
      const steps = await this.connection.diagnose((now) => {
        if (!signal.aborted) {
          this.steps = now;
          this.host.notify();
        }
      }, signal);
      if (!signal.aborted && !this.connection.ready && steps.every((step) => step.state !== "fail")) {
        await this.connection.connect(true);
      }
    } catch (error) {
      if (!signal.aborted) {
        this.error = describe(error);
        this.host.notify();
      }
    }
  }

  // --- For the panel -----------------------------------------------------------------------------
  view() {
    const page = this.open && { id: this.open, loading: this.loading, error: this.error };
    return {
      pages: { team: this.has("team"), usage: this.has("usage"), summary: this.has("summary"), status: this.has("status") },
      commands: commandsFor(this.items, this.project).map(({ name, text, mode }) => ({ name, mode, hint: text.split("\n")[0].slice(0, 120) })),
      page: this.open === "team" ? { ...page, items: this.items, project: this.project }
        : this.open === "usage" ? { ...page, ...this.range, manager: this.isManager, everybody: this.everybody && this.isManager, limits: this.isManager && Boolean(this.connection.info?.features?.includes("limits")), report: this.report }
        : this.open === "summary" ? { ...page, weeksAgo: this.weeksAgo, week: this.week }
        : this.open === "status" ? { ...page, report: this.status }
        : this.open === "connection" ? { ...page, server: settings().serverUrl, choosesModel: this.choosesModel, model: this.model, found: this.found, saved: this.saved }
        : this.open === "diagnosis" ? { ...page, steps: this.steps }
        : page,
    };
  }
}

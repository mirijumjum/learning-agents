// What the agent was doing, kept on this computer after every step: if it stops (a limit, an error, VS Code closed),
// it can go on from there instead of starting again.
import * as fs from "node:fs";
import * as path from "node:path";
import type { PlanStep } from "./agentTools";
import type { Memory } from "./agentLoop";
import type { Points } from "./checkpoints";
import type { Selection, ToolStep } from "./models";
import type { WorkChange } from "./workCopy";

const VERSION = 1;
const KEEP_MS = 14 * 24 * 3600_000;
const KEEP = 20;

export interface SavedRun {
  root: string;
  /** What the developer wrote, and what the model got with it. */
  task: string;
  question: string;
  /** The files that went with the message: they are read again. */
  files: string[];
  selection?: Selection;
  guide?: string;
  active?: string;
  steps: ToolStep[];
  /** The summary that stands for the first of them, if they no longer fit. */
  memory?: Memory;
  /** What the developer said while it worked and it had not read yet. */
  unread?: string[];
  /** What it had changed in its copy. */
  changes: WorkChange[];
  /** The names of what it made that is not text: its content is not kept. */
  documents?: string[];
  plan: PlanStep[];
  /** The developer has said yes to the plan. */
  approved: boolean;
  /** It has already reviewed its own changes. */
  reviewed?: boolean;
  /** The moments it can go back to. */
  back?: Points;
}

/** One file per item, in a folder of the extension's own storage. The old ones are deleted. */
export class FileStore<T> {
  private readonly ids = new Set<string>();

  constructor(private readonly folder: string, keep = KEEP, keepMs = KEEP_MS) {
    try {
      const files = fs.readdirSync(folder).filter((f) => f.endsWith(".json"))
        .map((f) => ({ id: f.slice(0, -5), time: fs.statSync(path.join(folder, f)).mtimeMs })).sort((a, b) => b.time - a.time);
      files.forEach(({ id, time }, i) => (i < keep && Date.now() - time < keepMs ? this.ids.add(id) : fs.rmSync(this.file(id), { force: true })));
    } catch {
      // nothing saved yet
    }
  }

  private file(id: string): string {
    return path.join(this.folder, `${id.replace(/[^\w-]/g, "_")}.json`);
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** It is a help: if the disk is full, the work goes on without it. */
  save(id: string, item: T): void {
    try {
      fs.mkdirSync(this.folder, { recursive: true });
      const file = this.file(id);
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: VERSION, item }));
      fs.renameSync(`${file}.tmp`, file);
      this.ids.add(id);
    } catch {
      this.remove(id);
    }
  }

  load(id: string): T | undefined {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file(id), "utf8")) as { version: number; item: T };
      return saved.version === VERSION ? saved.item : undefined;
    } catch {
      return undefined;
    }
  }

  remove(id: string): void {
    this.ids.delete(id);
    fs.rmSync(this.file(id), { force: true });
  }

  clear(): void {
    [...this.ids].forEach((id) => this.remove(id));
  }
}

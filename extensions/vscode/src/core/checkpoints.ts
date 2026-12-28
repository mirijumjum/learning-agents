// The moments of a task the agent can go back to: how its copy was after each step that changed something. Each text is
// kept once, however many moments have it.
import { createHash } from "node:crypto";
import type { PlanStep } from "./agentTools";
import type { SavedRun } from "./savedRuns";
import type { WorkChange } from "./workCopy";

const MAX_POINTS = 40;

interface PointFile {
  path: string;
  action: WorkChange["action"];
  /** Keys of `texts`. Undefined: there is no file. */
  before?: string;
  after?: string;
}

export interface Point {
  /** What it had just done, for the developer. */
  label: string;
  /** How many of the steps it had taken. */
  steps: number;
  plan: PlanStep[];
  files: PointFile[];
}

export interface Points {
  points: Point[];
  texts: Record<string, string>;
}

function keep(texts: Record<string, string>, text: string | undefined): string | undefined {
  if (text === undefined) {
    return undefined;
  }
  const key = createHash("sha1").update(text).digest("base64url");
  texts[key] = text;
  return key;
}

/** Adds a moment, unless the files are as in the latest one. Returns whether it did. */
export function addPoint(saved: Points, label: string, steps: number, plan: PlanStep[], changes: WorkChange[]): boolean {
  const files = changes.map(({ path, action, before, after }) => ({ path, action, before: keep(saved.texts, before), after: keep(saved.texts, after) }));
  const last = saved.points.at(-1);
  if (last && JSON.stringify(last.files) === JSON.stringify(files)) {
    return false;
  }
  saved.points.push({ label, steps, plan, files });
  saved.points.splice(0, saved.points.length - MAX_POINTS);
  return true;
}

/** The task as it was at one of its moments, to go on from there in another way. */
export function runAt(run: SavedRun, index: number): SavedRun | undefined {
  const { points, texts } = run.back ?? { points: [], texts: {} };
  const point = points[index];
  if (!point) {
    return undefined;
  }
  const text = (key: string | undefined) => (key === undefined ? undefined : texts[key]);
  return {
    ...run, steps: run.steps.slice(0, point.steps), plan: point.plan, reviewed: false,
    memory: run.memory && run.memory.covers <= point.steps ? run.memory : undefined,
    changes: point.files.map(({ path, action, before, after }) => ({ path, action, before: text(before), after: text(after) })),
    back: { points: points.slice(0, index + 1), texts },
  };
}

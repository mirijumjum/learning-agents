// Reads the whole repository as its plan says, and writes the notes of each area and the overview.
import * as fs from "node:fs";
import * as path from "node:path";
import type { GuidePart, GuideRequest, SourceFile } from "./models";
import {
  FORMAT, HEADER, OVERVIEW, areaCost, areaFile, estimate, loadIndex, packReads, readArea, readNotes, saveIndex, secondsFor, write,
  type Area, type Cost, type GuideIndex, type Measured, type Plan, type PlannedArea, type Speed,
} from "./projectGuide";
import { normalize, readText, toFull } from "./workspace";

export type WritePart = (request: GuideRequest, signal: AbortSignal) => Promise<GuidePart>;

export interface Progress {
  done: number;
  total: number;
  tokens: number;
  /** Seconds left at the pace so far (undefined until the first request ends). */
  left?: number;
}

export interface Outcome {
  tokens: number;
  seconds: number;
  measured: Measured;
}

/**
 * Does what the plan says. Each area is saved as soon as it is written, so a reading that is cancelled or
 * fails goes on from there the next time.
 */
export async function readRepository(
  plan: Plan,
  speed: Speed,
  writePart: WritePart,
  onProgress: (progress: Progress) => void,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<Outcome> {
  const pace = new Pace(plan, speed, onProgress, now);
  const index = startIndex(plan);
  const queue = [...plan.pending];
  let failure: unknown;
  const worker = async () => {
    for (let area = queue.shift(); area && failure === undefined; area = queue.shift()) {
      try {
        await readOneArea(plan, area, index, pace, writePart, signal);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: speed.parallel }, worker));
  if (failure !== undefined) {
    throw failure;
  }

  signal.throwIfAborted();
  const { root } = plan;
  const { text, tokens } = await writePart({ part: "overview", name: path.basename(root), files: overviewFiles(root, plan.areas, plan.readLimit) }, signal);
  write(root, OVERVIEW, `${HEADER}\n\n# ${path.basename(root)}\n\n${text}\n`);
  pace.finished(plan.overview, tokens);
  saveIndex(root, { ...index, complete: true });
  return pace.outcome();
}

/** The index with the areas that stay as they were, and without the notes of those that are gone. */
function startIndex(plan: Plan): GuideIndex {
  const { root } = plan;
  const earlier = loadIndex(root);
  if (earlier && earlier.demo !== plan.demo) {
    fs.rmSync(toFull(root, OVERVIEW), { force: true }); // never an example overview with real notes
  }
  for (const folder of plan.gone) {
    fs.rmSync(toFull(root, areaFile(folder)), { force: true });
  }
  const pending = new Set(plan.pending.map((a) => a.folder));
  return {
    format: FORMAT,
    demo: plan.demo,
    updated: new Date().toISOString(),
    complete: false,
    areas: (earlier?.demo === plan.demo ? earlier.areas : []).filter((a) => !pending.has(a.folder) && !plan.gone.includes(a.folder)),
  };
}

async function readOneArea(plan: Plan, area: PlannedArea, index: GuideIndex, pace: Pace, writePart: WritePart, signal: AbortSignal): Promise<void> {
  const { files, fingerprint } = readArea(plan.root, area); // as they are now, not when the plan was made
  const notes: string[] = [];
  for (const read of packReads(files, plan.readLimit)) {
    signal.throwIfAborted();
    const { text, tokens } = await writePart({ part: "area", name: area.folder || "(root of the repository)", files: read }, signal);
    notes.push(text);
    pace.finished(areaCost(read), tokens);
  }
  write(plan.root, areaFile(area.folder), `${HEADER}\n\n# ${area.folder || "Root of the repository"}\n\n${notes.join("\n\n---\n\n")}\n`);
  index.areas.push({ folder: area.folder, fingerprint, files: files.map((f) => f.path) });
  saveIndex(plan.root, index);
}

/** How the reading goes: what is done, what is left at this pace, and how far it was from what was expected. */
class Pace {
  private readonly started: number;
  private readonly expected: number;
  private readonly progress: Progress;
  private expectedDone = 0;
  private expectedTokens = 0;

  constructor(private readonly plan: Plan, private readonly speed: Speed, private readonly onProgress: (progress: Progress) => void, private readonly now: () => number) {
    this.started = now();
    const costs = [...plan.pending.flatMap((a) => a.reads), plan.overview];
    this.expected = costs.reduce((sum, cost) => sum + secondsFor(cost, speed), 0);
    this.progress = { done: 0, total: costs.length, tokens: 0 };
    onProgress({ ...this.progress });
  }

  finished(cost: Cost, tokens: number): void {
    this.progress.done++;
    this.progress.tokens += tokens;
    this.expectedDone += secondsFor(cost, this.speed);
    this.expectedTokens += cost.input + cost.output;
    this.progress.left = (this.seconds * Math.max(0, this.expected - this.expectedDone)) / this.expectedDone;
    this.onProgress({ ...this.progress });
  }

  outcome(): Outcome {
    const { seconds, progress: { tokens } } = this;
    const foreseen = estimate(this.plan, this.speed, { tokens: 1, seconds: 1 });
    return { tokens, seconds, measured: { tokens: ratio(tokens, this.expectedTokens), seconds: ratio(seconds, foreseen.secondsFrom) } };
  }

  private get seconds(): number {
    return (this.now() - this.started) / 1000;
  }
}

/** The files the overview is written from: the notes of every area, the README and build files, and the list of files. */
function overviewFiles(root: string, areas: Area[], readLimit: number): SourceFile[] {
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n(cut)` : text);
  const paths = areas.flatMap((a) => a.paths);
  const about = paths.filter((p) => /^(readme[^/]*|package\.json|pyproject\.toml|makefile|dockerfile|docker-compose\.ya?ml|compose\.ya?ml|pom\.xml|build\.gradle(\.kts)?|cargo\.toml|go\.mod|[^/]*\.sln)$/i.test(p)).slice(0, 6);
  const share = Math.floor((readLimit * 0.6) / Math.max(1, areas.length)) - 100;
  const notes = areas.map((a) => `# ${a.folder || "(root)"}\n\n${clip(readNotes(root, areaFile(a.folder)) ?? "", Math.max(share, 100))}`).join("\n\n");
  const files = [{ path: "NOTES-OF-EACH-AREA.md", content: clip(notes, readLimit * 0.65) }];
  for (const relative of about) {
    files.push({ path: relative, content: clip(normalize(readText(path.join(root, relative)) ?? ""), (readLimit * 0.2) / about.length) });
  }
  return [...files, { path: "LIST-OF-FILES.txt", content: clip(paths.join("\n"), readLimit * 0.12) }];
}

/** Kept within reason: one odd reading must not make every later estimate absurd. */
function ratio(actual: number, foreseen: number): number {
  return foreseen > 0 && actual > 0 ? Math.min(20, Math.max(0.05, actual / foreseen)) : 1;
}

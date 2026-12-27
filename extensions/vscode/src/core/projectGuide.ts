// The project guide: notes about the whole repository, kept in its .patogramer folder, that go with every
// message so the model knows the project. The code is read by areas (folders): each has its own notes and a
// fingerprint of its code, so a later reading only goes through the areas that changed.
//
//   .patogramer/overview.md        what the project is and how it fits together
//   .patogramer/areas/<folder>.md  the notes of each area (root.md for the files at the root)
//   .patogramer/index.json         which files each area has, and their fingerprint
import * as fs from "node:fs";
import * as path from "node:path";
import type { GuidePart, GuideRequest, SourceFile } from "./models";
import { hasPrivateKey, isGenerated, isSecret, repositoryFiles } from "./repository";
import { GUIDE_FOLDER, MAX_FILES, MAX_FILE_BYTES, hash, isTextFile, normalize, toFull } from "./workspace";

export const OVERVIEW = `${GUIDE_FOLDER}/overview.md`;
const INDEX = `${GUIDE_FOLDER}/index.json`;
const FORMAT = 1;

// --- What is read ---------------------------------------------------------------------------------
/** Documents that can pass for text: they start with some. */
const DOCUMENT = /\.(pdf|ps|eps|ai|rtf|ipynb|drawio|excalidraw)$/;

export interface Skipped {
  /** Left out because they may hold secrets: nobody is asked file by file in a reading this large. */
  secrets: string[];
  generated: number;
  /** Not text, empty or too large. */
  other: number;
}

export interface Listing {
  files: Array<{ path: string; size: number }>;
  skipped: Skipped;
}

/** The files of the repository worth reading: what Git does not ignore, without secrets, binaries or generated files. */
export async function listRepository(root: string, signal?: AbortSignal): Promise<Listing> {
  const files: Listing["files"] = [];
  const skipped: Skipped = { secrets: [], generated: 0, other: 0 };
  for (const file of await repositoryFiles(root, signal)) {
    if (isSecret(file.path)) {
      skipped.secrets.push(file.path);
    } else if (isGenerated(file.path)) {
      skipped.generated++;
    } else if (file.size === 0 || file.size > MAX_FILE_BYTES || DOCUMENT.test(file.path.toLowerCase()) || !isTextFile(path.join(root, file.path))) {
      skipped.other++;
    } else {
      files.push(file);
    }
  }
  return { files, skipped };
}

// --- Areas ----------------------------------------------------------------------------------------
export interface Area {
  /** The folder ("" is the root of the repository). */
  folder: string;
  paths: string[];
}

/** A folder smaller than this part of a reading does not get notes of its own: it goes with its parent's files. */
const SMALL = 1 / 6;

/** Splits the repository into areas: a folder that can be read at once is one; a larger one is split by its subfolders. */
export function splitAreas(files: Listing["files"], readLimit: number): Area[] {
  const split = (folder: string, inside: Listing["files"]): Area[] => {
    const total = inside.reduce((sum, f) => sum + f.size, 0);
    if (total <= readLimit) {
      return [{ folder, paths: inside.map((f) => f.path) }];
    }
    const own: string[] = [];
    const children = new Map<string, Listing["files"]>();
    const start = folder ? folder.length + 1 : 0;
    for (const file of inside) {
      const slash = file.path.indexOf("/", start);
      const child = slash < 0 ? undefined : file.path.slice(0, slash);
      if (child === undefined) {
        own.push(file.path);
      } else {
        const its = children.get(child);
        if (its) {
          its.push(file);
        } else {
          children.set(child, [file]);
        }
      }
    }
    const areas: Area[] = [];
    for (const [child, its] of children) {
      if (its.reduce((sum, f) => sum + f.size, 0) < readLimit * SMALL) {
        own.push(...its.map((f) => f.path));
      } else {
        areas.push(...split(child, its));
      }
    }
    return own.length ? [{ folder, paths: own.sort() }, ...areas] : areas;
  };
  return files.length ? split("", files) : [];
}

/** Where the notes of an area are kept. */
export function areaFile(folder: string): string {
  return folder ? `${GUIDE_FOLDER}/areas/${folder}.md` : `${GUIDE_FOLDER}/root.md`;
}

/** Cuts a text into pieces of at most `limit` characters, at the end of a line when there is one. */
function pieces(text: string, limit: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const line = rest.lastIndexOf("\n", limit - 1) + 1;
    const end = line > limit / 2 ? line : limit;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return [...parts, rest];
}

/** The files of an area in as few requests as fit: at most `limit` characters each. A longer file is sent in parts. */
export function packReads(files: SourceFile[], limit: number): SourceFile[][] {
  const reads: SourceFile[][] = [];
  let current: SourceFile[] = [];
  let used = 0;
  for (const file of files) {
    const room = Math.max(1000, limit - file.path.length - 80); // the path and the marks around the content
    const parts = pieces(file.content, room);
    parts.forEach((content, i) => {
      const part = { path: file.path, content: parts.length > 1 ? `(part ${i + 1} of ${parts.length} of this file)\n${content}` : content };
      const size = part.content.length + part.path.length;
      // Two parts of a file never go in the same request: the server takes each path once.
      if (current.length && (used + size > limit || current.length >= MAX_FILES || i > 0)) {
        reads.push(current);
        current = [];
        used = 0;
      }
      current.push(part);
      used += size;
    });
  }
  return current.length ? [...reads, current] : reads;
}

/** Not text after all: more than one character in a hundred cannot be read (an old encoding has only a few). */
function isGarbled(content: string): boolean {
  return (content.match(/\uFFFD/g)?.length ?? 0) > content.length / 100;
}

/** The files of an area as they are on disk now, and their fingerprint. One with a private key, or that is not text, is left out. */
export function readArea(root: string, area: Area): { files: SourceFile[]; fingerprint: string } {
  const files: SourceFile[] = [];
  for (const relative of area.paths) {
    let content: string;
    try {
      content = normalize(fs.readFileSync(path.join(root, relative), "utf8"));
    } catch {
      continue; // gone meanwhile
    }
    if (!hasPrivateKey(content) && !isGarbled(content)) {
      files.push({ path: relative, content });
    }
  }
  return { files, fingerprint: hash(files.map((f) => `${f.path}\0${hash(f.content)}`).join("\n")) };
}

// --- The guide on disk ----------------------------------------------------------------------------
export interface IndexedArea {
  folder: string;
  fingerprint: string;
  files: string[];
}

export interface GuideIndex {
  format: number;
  /** Written by the demo: example text, never sent to a model. */
  demo: boolean;
  updated: string;
  /** False while a reading is unfinished: the overview is missing or older than the notes. */
  complete: boolean;
  areas: IndexedArea[];
}

const isText = (value: unknown): value is string => typeof value === "string";
const isFolder = (value: unknown) => isText(value) && !/[\\:]|(^|\/)\.{0,2}(\/|$)/.test(value || "root");

/** The index, if there is one this version understands. Anybody can edit it, so nothing in it is taken for granted. */
export function loadIndex(root: string): GuideIndex | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, INDEX), "utf8")) as Partial<GuideIndex>;
    if (raw.format !== FORMAT || !Array.isArray(raw.areas)) {
      return undefined;
    }
    const areas = raw.areas.filter((a) => a && isFolder(a.folder) && isText(a.fingerprint) && Array.isArray(a.files) && a.files.every(isText));
    return { format: FORMAT, demo: raw.demo === true, updated: isText(raw.updated) ? raw.updated : "", complete: raw.complete === true, areas };
  } catch {
    return undefined;
  }
}

/** Reads a file of the guide, without the line that says who wrote it. */
export function readNotes(root: string, relative: string): string | undefined {
  try {
    return normalize(fs.readFileSync(toFull(root, relative), "utf8")).replace(/^<!--.*?-->\s*/s, "").trim();
  } catch {
    return undefined;
  }
}

function write(root: string, relative: string, text: string): void {
  const full = toFull(root, relative); // refuses links and anything outside the repository
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

function saveIndex(root: string, index: GuideIndex): void {
  const areas = [...index.areas].sort((a, b) => (a.folder < b.folder ? -1 : 1));
  write(root, INDEX, `${JSON.stringify({ ...index, areas }, null, 2)}\n`);
}

const HEADER = "<!-- Written by Patogramer when it read the repository. It is written again when the code changes: edits here are lost. -->";

// --- The plan and its estimate ----------------------------------------------------------------------
/** One request to the model: about how many tokens go in and come out. */
export interface Cost {
  input: number;
  output: number;
}

export interface PlannedArea extends Area {
  reads: Cost[];
}

export interface Plan {
  root: string;
  readLimit: number;
  demo: boolean;
  files: number;
  /** All the areas of the repository, and the ones to read now. */
  areas: Area[];
  pending: PlannedArea[];
  overview: Cost;
  /** The notes there are, of areas that no longer exist. */
  gone: string[];
  skipped: Skipped;
  /** The guide is up to date: nothing to do. */
  upToDate: boolean;
}

const CHARS_PER_TOKEN = 3.5; // code, on average
const INSTRUCTIONS = 500;
const OVERVIEW_OUTPUT = 1500;

function areaCost(files: SourceFile[]): Cost {
  const chars = files.reduce((sum, f) => sum + f.content.length + f.path.length + 40, 0);
  return { input: INSTRUCTIONS + Math.ceil(chars / CHARS_PER_TOKEN), output: Math.min(300 + 70 * files.length, 2000) };
}

/** Looks at the whole repository and decides what has to be read, without sending anything. */
export async function planReading(root: string, options: { readLimit: number; demo: boolean }, signal?: AbortSignal): Promise<Plan> {
  const { files, skipped } = await listRepository(root, signal);
  const areas = splitAreas(files, options.readLimit);
  const index = loadIndex(root);
  const known = new Map(index && index.demo === options.demo ? index.areas.map((a) => [a.folder, a]) : []);
  const pending: PlannedArea[] = [];
  for (const area of areas) {
    signal?.throwIfAborted();
    const now = readArea(root, area);
    if (known.get(area.folder)?.fingerprint !== now.fingerprint || readNotes(root, areaFile(area.folder)) === undefined) {
      pending.push({ ...area, reads: packReads(now.files, options.readLimit).map(areaCost) });
    }
    await new Promise((resolve) => setImmediate(resolve)); // a large repository must not freeze VS Code
  }
  const folders = new Set(areas.map((a) => a.folder));
  const gone = (index?.areas ?? []).map((a) => a.folder).filter((folder) => !folders.has(folder));
  const notes = areas.length * 2500; // characters of notes per area, about
  return {
    root,
    readLimit: options.readLimit,
    demo: options.demo,
    files: files.length,
    areas,
    pending,
    overview: { input: INSTRUCTIONS + Math.ceil(Math.min(options.readLimit, notes + 6000) / CHARS_PER_TOKEN), output: OVERVIEW_OUTPUT },
    gone,
    skipped,
    upToDate: !pending.length && !gone.length && Boolean(index?.complete) && readNotes(root, OVERVIEW) !== undefined,
  };
}

/** Tokens per second a kind of server reads and writes, until this one has been measured. */
interface Speed {
  read: number;
  write: number;
  /** Seconds before it starts. */
  wait: number;
  /** Requests at the same time (others use the server too). */
  parallel: number;
}

export function speedOf(mode: string): Speed {
  return mode === "local" ? { read: 400, write: 25, wait: 1, parallel: 1 } : { read: 4000, write: 60, wait: 3, parallel: 2 };
}

export function secondsFor(cost: Cost, speed: Speed): number {
  return speed.wait + cost.input / speed.read + cost.output / speed.write;
}

/** How far a server is from the figures above, measured in its earlier readings (1 = as expected). */
export interface Measured {
  tokens: number;
  seconds: number;
}

export interface Estimate {
  tokens: number;
  /** The same unless it is the first time with this server: then, a range. */
  secondsFrom: number;
  secondsTo: number;
  measured: boolean;
}

export function estimate(plan: Plan, speed: Speed, measured?: Measured): Estimate {
  if (plan.upToDate) {
    return { tokens: 0, secondsFrom: 0, secondsTo: 0, measured: Boolean(measured) };
  }
  const reads = plan.pending.flatMap((a) => a.reads);
  const times = reads.map((r) => secondsFor(r, speed));
  const total = times.reduce((sum, s) => sum + s, 0);
  const seconds = (Math.max(total / speed.parallel, ...times, 0) + secondsFor(plan.overview, speed)) * (measured?.seconds ?? 1);
  const tokens = [...reads, plan.overview].reduce((sum, r) => sum + r.input + r.output, 0) * (measured?.tokens ?? 1);
  return measured
    ? { tokens, secondsFrom: seconds, secondsTo: seconds, measured: true }
    : { tokens, secondsFrom: seconds / 2, secondsTo: seconds * 2.5, measured: false };
}

// --- Reading ----------------------------------------------------------------------------------------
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

/** The files the overview is written from: the notes of every area, the README and build files, and the list of files. */
function overviewFiles(root: string, areas: Area[], readLimit: number): SourceFile[] {
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n(cut)` : text);
  const paths = areas.flatMap((a) => a.paths);
  const about = paths.filter((p) => /^(readme[^/]*|package\.json|pyproject\.toml|makefile|dockerfile|docker-compose\.ya?ml|compose\.ya?ml|pom\.xml|build\.gradle(\.kts)?|cargo\.toml|go\.mod|[^/]*\.sln)$/i.test(p)).slice(0, 6);
  const share = Math.floor((readLimit * 0.6) / Math.max(1, areas.length)) - 100;
  const notes = areas.map((a) => `# ${a.folder || "(root)"}\n\n${clip(readNotes(root, areaFile(a.folder)) ?? "", Math.max(share, 100))}`).join("\n\n");
  const files = [{ path: "NOTES-OF-EACH-AREA.md", content: clip(notes, readLimit * 0.65) }];
  for (const relative of about) {
    files.push({ path: relative, content: clip(normalize(fs.readFileSync(path.join(root, relative), "utf8")), (readLimit * 0.2) / about.length) });
  }
  return [...files, { path: "LIST-OF-FILES.txt", content: clip(paths.join("\n"), readLimit * 0.12) }];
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
  const { root, readLimit } = plan;
  const earlier = loadIndex(root);
  const pendingFolders = new Set(plan.pending.map((a) => a.folder));
  const index: GuideIndex = {
    format: FORMAT,
    demo: plan.demo,
    updated: new Date().toISOString(),
    complete: false,
    areas: (earlier?.demo === plan.demo ? earlier.areas : []).filter((a) => !pendingFolders.has(a.folder) && !plan.gone.includes(a.folder)),
  };
  if (earlier && earlier.demo !== plan.demo) {
    fs.rmSync(toFull(root, OVERVIEW), { force: true }); // never an example overview with real notes
  }
  for (const folder of plan.gone) {
    fs.rmSync(toFull(root, areaFile(folder)), { force: true });
  }

  const started = now();
  const allCosts = [...plan.pending.flatMap((a) => a.reads), plan.overview];
  const expected = allCosts.reduce((sum, c) => sum + secondsFor(c, speed), 0);
  const progress: Progress = { done: 0, total: allCosts.length, tokens: 0 };
  let expectedDone = 0;
  let expectedTokens = 0;
  const finished = (cost: Cost, tokens: number) => {
    progress.done++;
    progress.tokens += tokens;
    expectedDone += secondsFor(cost, speed);
    expectedTokens += cost.input + cost.output;
    progress.left = (((now() - started) / 1000) * Math.max(0, expected - expectedDone)) / expectedDone;
    onProgress({ ...progress });
  };
  onProgress({ ...progress });

  const queue = [...plan.pending];
  let failure: unknown;
  const worker = async () => {
    for (let area = queue.shift(); area && failure === undefined; area = queue.shift()) {
      try {
        const { files, fingerprint } = readArea(root, area); // as they are now, not when the plan was made
        const notes: string[] = [];
        for (const read of packReads(files, readLimit)) {
          signal.throwIfAborted();
          const { text, tokens } = await writePart({ part: "area", name: area.folder || "(root of the repository)", files: read }, signal);
          notes.push(text);
          finished(areaCost(read), tokens);
        }
        write(root, areaFile(area.folder), `${HEADER}\n\n# ${area.folder || "Root of the repository"}\n\n${notes.join("\n\n---\n\n")}\n`);
        index.areas.push({ folder: area.folder, fingerprint, files: files.map((f) => f.path) });
        saveIndex(root, index);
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
  const { text, tokens } = await writePart({ part: "overview", name: path.basename(root), files: overviewFiles(root, plan.areas, readLimit) }, signal);
  write(root, OVERVIEW, `${HEADER}\n\n# ${path.basename(root)}\n\n${text}\n`);
  finished(plan.overview, tokens);
  saveIndex(root, { ...index, complete: true });

  const seconds = (now() - started) / 1000;
  const foreseen = estimate(plan, speed, { tokens: 1, seconds: 1 });
  return {
    tokens: progress.tokens,
    seconds,
    measured: { tokens: ratio(progress.tokens, expectedTokens), seconds: ratio(seconds, foreseen.secondsFrom) },
  };
}

/** Kept within reason: one odd reading must not make every later estimate absurd. */
function ratio(actual: number, foreseen: number): number {
  return foreseen > 0 && actual > 0 ? Math.min(20, Math.max(0.05, actual / foreseen)) : 1;
}

// --- Using it ---------------------------------------------------------------------------------------
/** The most guide sent with a message (about 4,500 tokens). */
export const MAX_GUIDE_TEXT = 16_000;

/** Words of a question that may be in the notes: names and terms, not the small words of a sentence. */
function terms(question: string): string[] {
  const words = question.toLowerCase().match(/[\p{L}_][\p{L}\p{N}_]{3,}/gu) ?? [];
  return [...new Set(words)].slice(0, 60);
}

/**
 * The part of the guide for one message: the overview, the notes of the areas of the files sent and then those
 * that talk about what is asked, as many as fit.
 */
export function guideText(root: string, index: GuideIndex, question: string, sent: string[], limit = MAX_GUIDE_TEXT): string {
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n(cut)` : text);
  const parts: string[] = [];
  const overview = readNotes(root, OVERVIEW);
  if (overview) {
    parts.push(clip(overview, limit / 2));
  }
  let left = limit - (parts[0]?.length ?? 0);
  const wanted = terms(question);
  const ranked = index.areas
    .map((area) => {
      const notes = readNotes(root, areaFile(area.folder)) ?? "";
      const lower = notes.toLowerCase();
      const own = sent.filter((p) => area.files.includes(p)).length;
      return { notes, own, hits: wanted.filter((w) => lower.includes(w)).length };
    })
    .filter((a) => a.notes && (a.own || a.hits))
    .sort((a, b) => b.own - a.own || b.hits - a.hits);
  for (const { notes } of ranked) {
    if (left < 1000) {
      break;
    }
    const text = clip(notes, left - 20);
    parts.push(text);
    left -= text.length + 10;
  }
  return parts.join("\n\n---\n\n");
}

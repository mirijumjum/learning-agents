// The conflicts Git leaves in the files when it cannot join two changes, and what each side wanted, for the model.
import { toText } from "./encoding";
import { git, gitBytes, mayHoldSecrets, normalize } from "./workspace";

const START = /^<{7}( |$)/;
const BASE = /^\|{7}( |$)/;
const MIDDLE = /^={7}$/;
const END = /^>{7}( |$)/;

/** The lines (0-based) where each conflict starts. Only whole ones count: a text may have a line of "=======". */
export function conflictsIn(text: string): number[] {
  const starts: number[] = [];
  let start: number | undefined;
  let middle = false;
  normalize(text).split("\n").forEach((line, i) => {
    if (START.test(line)) {
      start = i;
      middle = false;
    } else if (MIDDLE.test(line)) {
      middle = start !== undefined;
    } else if (END.test(line) && middle) {
      starts.push(start!);
      start = undefined;
      middle = false;
    }
  });
  return starts;
}

/** Some mark is left, even of a conflict that was only half resolved. */
export function hasMarks(text: string): boolean {
  return normalize(text).split("\n").some((line) => START.test(line) || BASE.test(line) || END.test(line));
}

/** Both sides, one after the other, without the marks: what the demo does. */
export function keepBoth(text: string): string {
  let part: "out" | "side" | "base" = "out";
  return normalize(text).split("\n").filter((line) => {
    if (START.test(line)) {
      part = "side";
    } else if (part !== "out" && BASE.test(line)) {
      part = "base";
    } else if (part !== "out" && MIDDLE.test(line)) {
      part = "side";
    } else if (part !== "out" && END.test(line)) {
      part = "out";
    } else {
      return part !== "base";
    }
    return false;
  }).join("\n");
}

/** The files Git says are in conflict, relative to the root. */
export async function conflictedFiles(root: string, signal?: AbortSignal): Promise<string[]> {
  const listed = await git(root, ["diff", "--name-only", "--relative", "--diff-filter=U", "-z"], signal);
  return [...new Set(listed.split("\0").filter(Boolean))];
}

/** What Git was doing, by the reference it leaves, and what each side is. A rebase goes first: it may leave the next one too. */
const DOING: Array<{ ref: string; upper: string; lower: string; whole: boolean }> = [
  { ref: "REBASE_HEAD", upper: "the branch the developer is rebasing onto, with their commits already moved", lower: "the developer's own commit that is being moved", whole: false },
  { ref: "MERGE_HEAD", upper: "the developer's branch", lower: "the branch that is being merged into it", whole: true },
  { ref: "CHERRY_PICK_HEAD", upper: "the developer's branch", lower: "the commit that is being brought to it", whole: false },
  { ref: "REVERT_HEAD", upper: "the developer's branch", lower: "the code without the commit below, that is being undone", whole: false },
];

const RULES =
  "These files have conflicts that Git left. Resolve all of them, and change nothing else. Return each file whole and without any conflict " +
  "mark (<<<<<<<, |||||||, =======, >>>>>>>). Join what both sides wanted; if both cannot be, choose one and say why. In the summary say, " +
  "for each conflict, what each side wanted and how you joined them, and what the developer should check.";

const cut = (text: string, room: number) => (text.length > room ? `${text.slice(0, Math.max(0, room))}\n[cut]` : text);

/** What the model needs to know to join both sides: which is which, their commits, and what each one changed. */
export async function conflictText(root: string, files: string[], room: number, signal?: AbortSignal): Promise<string> {
  const ask = (...args: string[]) => gitBytes(root, args, signal).then((raw) => toText(raw).text.trim(), () => {
    signal?.throwIfAborted();
    return "";
  });
  let doing: (typeof DOING)[number] | undefined;
  for (const one of DOING) {
    if (await ask("rev-parse", "--verify", "--quiet", one.ref)) {
      doing = one;
      break;
    }
  }
  const upper = doing?.upper ?? "the code the developer had";
  const lower = doing?.lower ?? "the changes that are being applied to it";
  const parts = [`${RULES}\n\nIn each conflict, the upper side (after <<<<<<<) is ${upper}. The lower side (before >>>>>>>) is ${lower}.`];
  const each = Math.floor((room - parts[0].length) / Math.max(1, files.length)) - 200;
  for (const file of files.filter((f) => !mayHoldSecrets(f))) {
    const log = (...range: string[]) => ask("log", "-8", "--no-color", "--date=short", "--format=%h %ad %s", ...range);
    const base = doing && await ask("merge-base", "HEAD", doing.ref);
    const sides = [
      { name: "upper", stage: 2, commits: base ? await log(`${base}..HEAD`, "--", file) : "" },
      { name: "lower", stage: 3, commits: !doing ? "" : !doing.whole ? await log("-1", doing.ref) : base ? await log(`${base}..${doing.ref}`, "--", file) : "" },
    ];
    for (const { name, stage, commits } of sides) {
      const diff = await ask("diff", "--no-color", "--no-ext-diff", `:1:./${file}`, `:${stage}:./${file}`);
      const changed = diff.slice(Math.max(0, diff.indexOf("@@"))); // without the names, that are those of two blobs
      const about = [commits && `Its commits:\n${cut(commits, 800)}`, changed && `What it changed:\n${cut(changed, Math.floor(each / 2) - Math.min(800, commits.length))}`].filter(Boolean);
      if (about.length) {
        parts.push(`${file}, the ${name} side. ${about.join("\n")}`);
      }
    }
  }
  return parts.join("\n\n");
}

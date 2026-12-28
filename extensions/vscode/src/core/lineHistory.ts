// Why some lines are as they are: the commits that wrote them, for the model.
import { toText } from "./encoding";
import { diffLines } from "./lineDiff";
import { gitBytes } from "./workspace";

const MAX_COMMITS = 8;
const MAX_MESSAGE = 1500;
const MAX_PATCH = 2500;

const RULES =
  "The developer wants to know why these lines are as they are. Below is their history in Git, the newest commit first. Explain the reasons, " +
  "naming the commits (short hash and date) they come from. Keep apart what the messages say and what you deduce from the changes, and if " +
  "nothing says why, say so: do not make up a reason. A commit that only moves or reformats the lines is not the reason. End with what to bear " +
  "in mind before changing them.";

/** The same lines (1-based, both included) in an earlier text; undefined if none of them was there. */
export function linesBefore(before: string, now: string, start: number, end: number): { start: number; end: number; changed: boolean } | undefined {
  let was = 0;
  let is = 0;
  let first: number | undefined;
  let last = 0;
  let changed = false;
  for (const { kind } of diffLines(before, now)) {
    was += kind === "+" ? 0 : 1;
    is += kind === "-" ? 0 : 1;
    if (kind === "-") {
      changed ||= is >= start && is < end;
    } else if (is >= start && is <= end) {
      if (kind === "+") {
        changed = true;
      } else {
        first ??= was;
        last = was;
      }
    }
  }
  return first === undefined ? undefined : { start: first, end: last, changed };
}

/** The history of some lines (1-based) of a file whose text is now `text`, or undefined if no commit has them. */
export async function lineHistory(root: string, relative: string, text: string, start: number, end: number, room: number, signal?: AbortSignal): Promise<string | undefined> {
  const committed = await gitBytes(root, ["show", `HEAD:./${relative}`], signal).then((raw) => toText(raw).text, () => {
    signal?.throwIfAborted();
    return undefined; // a new file, or no commits yet
  });
  const lines = committed === undefined ? undefined : linesBefore(committed, text, start, end);
  if (!lines) {
    return undefined;
  }
  const log = toText(await gitBytes(root, ["log", `-${MAX_COMMITS}`, "--no-color", "--no-ext-diff", "--no-textconv", "--date=short", "--format=%x00%h %ad%n%B%x00", `-L${lines.start},${lines.end}:${relative}`], signal)).text;
  const [, ...pieces] = log.split("\0");
  let left = room - RULES.length - 200;
  const commits: string[] = [];
  for (let i = 0; i + 1 < pieces.length && left > 0; i += 2) {
    const patch = pieces[i + 1];
    const commit = `Commit ${pieces[i].trim().slice(0, MAX_MESSAGE)}\n${patch.slice(Math.max(0, patch.indexOf("@@"))).trim().slice(0, MAX_PATCH)}`.slice(0, left);
    commits.push(commit);
    left -= commit.length;
  }
  if (!commits.length) {
    return undefined;
  }
  return [RULES, lines.changed ? "Some of these lines have changes that are not committed yet: nothing is known of those." : "", ...commits].filter(Boolean).join("\n\n");
}

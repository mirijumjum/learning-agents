// Several helpers change different parts of the project at once, each in its own copy of what the agent has done so far.
// Then all of it is put together in the agent's copy.
import { sameBytes } from "./documents";
import { t } from "./i18n";
import { ToolError } from "./toolbox";
import { WorkCopy, mergeChanges } from "./workCopy";

const MIN_PARTS = 2;
const MAX_PARTS = 4;
const AT_ONCE = 2;
const MAX_REPORT = 4000;

export interface WorkPart {
  title: string;
  task: string;
  /** Routine work, for the fast model. */
  simple: boolean;
}

export function partsOf(args: Record<string, unknown>): WorkPart[] {
  const parts = (Array.isArray(args.parts) ? args.parts : []).flatMap((raw: unknown): WorkPart[] => {
    const { title, task, simple } = (raw ?? {}) as Partial<WorkPart>;
    return typeof task === "string" && task.trim() ? [{ title: String(title ?? "").trim() || t("a part"), task: task.trim(), simple: simple === true }] : [];
  });
  if (parts.length < MIN_PARTS || parts.length > MAX_PARTS) {
    throw new ToolError(`"parts" must have from ${MIN_PARTS} to ${MAX_PARTS} parts, each with its title and task.`);
  }
  return parts;
}

/**
 * Gives each part to `work`, in a copy of its own, and brings the changes to `copy`. Returns what the agent has to know:
 * what each helper says, and what could not be put together.
 */
export async function shareWork(copy: WorkCopy, parts: WorkPart[], work: (part: WorkPart, own: WorkCopy, index: number) => Promise<string>, signal: AbortSignal): Promise<string> {
  const copies: WorkCopy[] = [];
  try {
    for (const _ of parts) { // one at a time: they use the same repository
      copies.push(await copy.fork(signal));
    }
    const said: string[] = [];
    let next = 0;
    const helper = async () => {
      for (let i = next++; i < parts.length; i = next++) {
        try {
          said[i] = await work(parts[i], copies[i], i);
        } catch (error) {
          signal.throwIfAborted();
          said[i] = `It stopped: ${error instanceof Error ? error.message : String(error)}. What it had done is included.`;
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, helper));
    signal.throwIfAborted();
    const reports: string[] = [];
    for (const [i, part] of parts.entries()) {
      const { done, clashes } = await bring(copies[i], copy);
      reports.push([
        `## ${part.title}`,
        said[i].slice(0, MAX_REPORT),
        done.length ? `Changed: ${done.join(", ")}` : "It changed nothing.",
        ...(clashes.length ? [`NOT included, because another part or you changed the same lines: ${clashes.join(", ")}. Do it yourself.`] : []),
      ].join("\n\n"));
    }
    return `${reports.join("\n\n")}\n\nTheir changes are now with yours. Check the result.`;
  } finally {
    copies.forEach((own) => own.dispose());
  }
}

/** Brings the changes of a helper's copy to the agent's. */
async function bring(from: WorkCopy, to: WorkCopy): Promise<{ done: string[]; clashes: string[] }> {
  const { changes, documents, skipped } = await from.changes();
  const done: string[] = [];
  const clashes = [...skipped];
  for (const { path, before, after } of changes) {
    const now = to.read(path);
    const same = now === undefined ? before === undefined : before !== undefined && to.isSame(now, before);
    const merged = same ? after : now !== undefined && before !== undefined && after !== undefined ? await mergeChanges(now, before, after) : undefined;
    if (!same && merged === undefined) {
      clashes.push(path);
    } else if (merged === undefined) {
      to.remove(path);
      done.push(path);
    } else {
      to.write(path, merged);
      done.push(path);
    }
  }
  for (const { path, before, after } of documents) {
    const now = to.readBytes(path);
    if (!sameBytes(now, before) && !sameBytes(now, after)) {
      clashes.push(path);
      continue;
    }
    if (after) {
      to.writeBytes(path, after);
    } else {
      to.remove(path);
    }
    done.push(path);
  }
  return { done, clashes };
}

// What is half way in the repository, for the start screen: how many files have no commit yet and how many have conflicts.
import { conflictedFiles } from "./conflicts";
import { GUIDE_FOLDER, git } from "./workspace";

export interface Moment {
  changes: number;
  conflicts: number;
}

const MAX_MS = 5000;

/** How many files `git status --porcelain -z` tells of. A renamed file comes with its old name after it. */
export function countStatus(status: string): number {
  const parts = status.split("\0").filter(Boolean);
  let count = 0;
  for (let i = 0; i < parts.length; i++) {
    count++;
    if (/^(R|C|.R|.C)/.test(parts[i])) {
      i++;
    }
  }
  return count;
}

/** Undefined without Git, or if it takes too long to say. */
export async function momentOf(root: string): Promise<Moment | undefined> {
  const signal = AbortSignal.timeout(MAX_MS);
  try {
    const [status, conflicts] = await Promise.all([
      git(root, ["status", "--porcelain", "-z", "--untracked-files=all", "--", ".", `:(exclude)${GUIDE_FOLDER}`], signal), conflictedFiles(root, signal),
    ]);
    const changes = countStatus(status);
    return changes ? { changes, conflicts: conflicts.length } : undefined;
  } catch {
    return undefined;
  }
}

// Commit messages and pull request descriptions, written by the model from the changes.
import type { SourceFile } from "./models";
import { MAX_CONTEXT_CHARS, git, gitDiff } from "./workspace";

export const DIFF_FILE = "git.diff";
export const COMMITS_FILE = "commits.txt";

/** Sent to the model in English, whatever the panel's language. */
export const COMMIT_PROMPT =
  "Write the git commit message for the changes in git.diff. Format: a summary line in the imperative mood, at most 72 " +
  "characters, no period at the end; then a blank line and, only if it helps, a short body (plain sentences or '- ' bullets, " +
  "lines up to 72 characters) saying what changed and why. Write in the language of the repository's existing text " +
  "(English if unsure). Do not mention AI, assistants or tools that wrote it, and add no trailers such as Co-Authored-By. " +
  "Answer with the message only, without quotes or code fences.";

export const PR_PROMPT =
  "Write the pull request description for the changes in git.diff (commits.txt lists the commits). Markdown: a first line " +
  "'# <title>' (at most 72 characters), then '## Summary' with 1-3 sentences, '## Changes' with bullets grouped by area, and " +
  "'## How to test' with concrete steps. Write in the language of the repository's existing text (English if unsure). " +
  "Do not invent anything that is not in the diff. Do not mention AI, assistants or tools that wrote it. Answer with the " +
  "description only.";

/** The model's answer without quotes or a fence around it. */
export function cleanAnswer(text: string): string {
  let clean = text.trim();
  const fence = clean.match(/^```[\w-]*\n([\s\S]*?)\n?```$/);
  if (fence) {
    clean = fence[1].trim();
  }
  if (/^(["'“]).*(["'”])$/s.test(clean) && !clean.slice(1, -1).includes("\n\n")) {
    clean = clean.slice(1, -1).trim();
  }
  return clean.replace(/\n*^Co-Authored-By:.*$/gim, "").trim();
}

/** The files changed in a unified diff, with lines added and removed. */
export function diffStats(diff: string): Array<{ path: string; added: number; removed: number }> {
  const stats: Array<{ path: string; added: number; removed: number }> = [];
  let current: { path: string; added: number; removed: number } | undefined;
  for (const line of diff.split("\n")) {
    const file = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (file) {
      current = { path: file[2], added: 0, removed: 0 };
      stats.push(current);
    } else if (current && line.startsWith("+") && !line.startsWith("+++")) {
      current.added++;
    } else if (current && line.startsWith("-") && !line.startsWith("---")) {
      current.removed++;
    }
  }
  return stats;
}

/** What demo mode answers: built from the diff alone, no model. */
export function demoCommitMessage(diff: string): string {
  const stats = diffStats(diff);
  const names = stats.map((s) => s.path.split("/").pop());
  const summary = names.length === 1 ? `Update ${names[0]}` : `Update ${names.length} files`;
  return [summary.slice(0, 72), "", ...stats.map((s) => `- ${s.path}: +${s.added} -${s.removed}`)].join("\n");
}

export function demoPrDescription(diff: string, commits: string): string {
  const stats = diffStats(diff);
  const title = commits.split("\n").find(Boolean)?.replace(/^[0-9a-f]{7,40}\s+/, "") || demoCommitMessage(diff).split("\n")[0];
  return [
    `# ${title}`, "", "## Summary", "", "(Demo mode: written from the diff, without a model.)", "",
    "## Changes", "", ...stats.map((s) => `- \`${s.path}\` (+${s.added} −${s.removed})`), "",
    "## How to test", "", "1. Build the project and run its tests.",
  ].join("\n");
}

/** The changes to describe in a commit: the staged ones, or else all of them (new files included). */
export async function commitDiff(root: string, signal?: AbortSignal): Promise<{ diff: string; staged: boolean }> {
  const staged = await git(root, ["diff", "--cached", "--no-color", "--no-ext-diff"], signal);
  if (staged.trim()) {
    return { diff: staged.slice(0, MAX_CONTEXT_CHARS), staged: true };
  }
  return { diff: await gitDiff(root, MAX_CONTEXT_CHARS, signal), staged: false };
}

/** The branch a pull request would go into: origin's default branch, else main or master. */
export async function baseBranch(root: string, signal?: AbortSignal): Promise<string | undefined> {
  const remoteHead = (await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], signal).catch(() => "")).trim();
  if (remoteHead) {
    return remoteHead;
  }
  for (const candidate of ["origin/main", "origin/master", "main", "master"]) {
    if (await git(root, ["rev-parse", "--verify", "--quiet", candidate], signal).then(() => true, () => false)) {
      return candidate;
    }
  }
  return undefined;
}

/** The diff and commits of the current branch against its base, as files for the model. */
export async function branchFiles(root: string, signal?: AbortSignal): Promise<{ base: string; files: SourceFile[] }> {
  const base = await baseBranch(root, signal);
  if (!base) {
    throw new Error("NO_BASE");
  }
  const diff = await git(root, ["diff", "--no-color", "--no-ext-diff", `${base}...HEAD`], signal);
  const commits = await git(root, ["log", "--no-color", "--format=%h %s", `${base}..HEAD`], signal);
  return { base, files: [{ path: DIFF_FILE, content: diff.slice(0, MAX_CONTEXT_CHARS - 20_000) }, { path: COMMITS_FILE, content: commits.slice(0, 20_000) }] };
}

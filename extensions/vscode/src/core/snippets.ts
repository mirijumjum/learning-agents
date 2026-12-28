// Code of other files that may help to complete what is being written: the piece of each file that shares the most
// names with the code around the cursor.
import type { Snippet, SourceFile } from "./models";
import { normalize } from "./workspace";

const LINES = 40;
const STEP = 20;
const MAX_SNIPPETS = 4;
const MAX_CHARS = 1800;
/** With fewer names in common, a file has nothing to do with this. */
const MIN_SHARED = 2;
/** Words that every file has. */
const COMMON = new Set("abstract async await bool boolean break case catch char class const continue def default delete double else enum export extends false final finally float for foreach from func function get if implements import in int interface internal let long namespace new none null object override package private protected public readonly return self set static string struct super switch this throw throws true try type undefined using value var virtual void while with yield".split(" "));

function names(text: string): Set<string> {
  return new Set((text.match(/[\p{L}_][\p{L}\p{N}_]{2,}/gu) ?? []).filter((word) => !COMMON.has(word.toLowerCase())));
}

/** The most useful piece of each file, the best first. `around` is the code by the cursor. */
export function bestSnippets(around: string, files: SourceFile[]): Snippet[] {
  const wanted = names(around);
  const found = files.flatMap((file) => {
    const lines = normalize(file.content).split("\n");
    let best = { score: 0, start: 0 };
    for (let start = 0; start === 0 || start + STEP < lines.length; start += STEP) {
      let score = 0;
      for (const name of names(lines.slice(start, start + LINES).join("\n"))) {
        score += Number(wanted.has(name));
      }
      if (score > best.score) {
        best = { score, start };
      }
    }
    const text = lines.slice(best.start, best.start + LINES).join("\n").slice(0, MAX_CHARS).trimEnd();
    return best.score >= MIN_SHARED ? [{ score: best.score, snippet: { path: file.path, text } }] : [];
  });
  return found.sort((a, b) => b.score - a.score).slice(0, MAX_SNIPPETS).map((f) => f.snippet);
}

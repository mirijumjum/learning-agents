// What the developer thinks of the answers. The server only counts it by kind of work: never what was asked, nor by whom.
import type { Entry } from "./history";

/** The modes of a message that are a kind of work by themselves (RATED in server/src/devfactory/usage.py). */
const MODES = ["ask", "agent", "review", "commit", "pr", "edit", "tests", "fix", "refactor", "document"];
/** Of those whose message says nothing useful. */
const KINDS: Record<string, string> = { answer: "ask", proposal: "edit", agent: "agent", review: "review" };

/** The kind of work of an answer, or undefined if it is not something to rate. */
export function ratedKind(entries: readonly Entry[], id: string): string | undefined {
  const at = entries.findIndex((e) => e.id === id);
  const entry = entries[at];
  if (entry?.role !== "assistant" || !(entry.kind in KINDS)) {
    return undefined;
  }
  const asked = entries.slice(0, at).reverse().find((e) => e.role === "user");
  return asked?.role === "user" && MODES.includes(asked.mode) ? asked.mode : KINDS[entry.kind];
}

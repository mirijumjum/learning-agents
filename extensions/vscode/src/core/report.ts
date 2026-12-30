// What the agent leaves when it finishes, at a glance: what was checked (the extension knows it, whatever the model says)
// and which files deserve a look.
import { t } from "./i18n";
import type { ChangeAction } from "./models";
import { RiskReason, riskOf } from "./risk";

export interface Check {
  state: "pass" | "fail" | "none";
  text: string;
}

export interface AgentReport {
  checks: Check[];
  look: Array<{ path: string; reason: RiskReason }>;
  /** Other things to know about the changes. */
  notes: string[];
}

export interface Work {
  /** The command that checks the project, how it ended the last time and whether the developer did not let it run. */
  check: { command: string | undefined; exitCode: number | undefined; refused: boolean };
  proof?: { command: string; proven: boolean };
  /** What its own review found; "failed" if it could not, undefined if it was not asked for. */
  review?: number | "failed";
  changes: Array<{ path: string; before?: string; after?: string }>;
  /** Those delivered whole, that are not text. */
  documents?: string[];
  /** Files the developer changed meanwhile in the same lines. */
  clashes: string[];
  skipped: string[];
}

const MAX_LOOK = 8;

const actionOf = ({ before, after }: { before?: string; after?: string }): ChangeAction => (after === undefined ? "delete" : before === undefined ? "create" : "modify");

/** The delicate files, and why. */
export function delicate(changes: Work["changes"]): AgentReport["look"] {
  return changes.flatMap((c) => {
    const { level, reason } = riskOf(c.path, actionOf(c), c.before, c.after);
    return level === "high" && reason ? [{ path: c.path, reason }] : [];
  });
}

export function checksOf({ check, proof, review }: Pick<Work, "check" | "proof" | "review">): Check[] {
  return [checkOf(check), ...(proof ? [proofOf(proof)] : []), ...(review === undefined ? [] : [reviewOf(review)])];
}

function checkOf({ command, exitCode, refused }: Work["check"]): Check {
  if (!command) {
    return { state: "none", text: t("Not tried: no tests or build were found in the project (setting devfactory.checkCommand), so you decide.") };
  }
  if (exitCode === undefined || refused) {
    return { state: "none", text: t("Not tried: `{0}` has not run.", command) };
  }
  return exitCode === 0 ? { state: "pass", text: t("Tried with `{0}`: it passes.", command) } : { state: "fail", text: t("Careful: `{0}` still fails with these changes.", command) };
}

/** Whether a test shows that the bug is fixed: it was tried here, whatever the model says. */
function proofOf({ command, proven }: NonNullable<Work["proof"]>): Check {
  return proven
    ? { state: "pass", text: t("Proven with a test: `{0}` fails without the fix and passes with it.", command) }
    : { state: "fail", text: t("Careful: the test `{0}` does not show that the bug is fixed.", command) };
}

function reviewOf(review: NonNullable<Work["review"]>): Check {
  if (review === "failed") {
    return { state: "none", text: t("It could not review its own changes.") };
  }
  return { state: "pass", text: review === 0 ? t("It reviewed its own changes and found nothing wrong.") : t("It reviewed its own changes, and went over {0} thing(s) that it found.", review) };
}

/** Undefined if it changed nothing: there is nothing to check. */
export function reportOf(work: Work): AgentReport | undefined {
  if (!work.changes.length && !work.documents?.length) {
    return undefined;
  }
  const look = delicate(work.changes);
  return {
    checks: checksOf(work),
    look: look.slice(0, MAX_LOOK),
    notes: [
      look.length > MAX_LOOK ? t("And {0} more delicate file(s): each has its mark in the list.", look.length - MAX_LOOK) : "",
      ...notesOf(work),
    ].filter(Boolean),
  };
}

export function notesOf({ clashes, skipped }: Pick<Work, "clashes" | "skipped">): string[] {
  return [
    clashes.length ? t("You changed these files meanwhile, in the same lines: check that nothing of yours is lost: {0}.", clashes.join(", ")) : "",
    skipped.length ? t("Not included, because of their format or size, or because they may hold secrets: {0}.", skipped.slice(0, 10).join(", ")) : "",
  ].filter(Boolean);
}

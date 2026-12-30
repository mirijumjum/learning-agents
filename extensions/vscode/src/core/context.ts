// Extra context sent with a message: the problems VS Code reports, the last command that failed in the
// terminal and the files the code uses. Everything here goes to the model, so it is in English.
import * as path from "node:path";
import type { Entry } from "./history";

export interface Problem {
  path: string;
  /** 1-based. */
  line: number;
  severity: "error" | "warning";
  message: string;
  source?: string;
  code?: string;
}

export interface FailedCommand {
  command: string;
  exitCode: number;
  output: string;
}

export const MAX_PROBLEMS = 40;
const MAX_CHANGES = 11_000;
const SEPARATOR = "\n\n---\n";

export function problemsText(problems: Problem[], where = "in these files"): string {
  if (!problems.length) {
    return "";
  }
  const lines = problems.slice(0, MAX_PROBLEMS).map((p) => {
    const where = [p.source, p.code].filter(Boolean).join(" ");
    return `- ${p.path}:${p.line}: ${p.severity}${where ? ` [${where}]` : ""}: ${p.message.replace(/\s+/g, " ").trim()}`;
  });
  const more = problems.length > MAX_PROBLEMS ? `\n- … and ${problems.length - MAX_PROBLEMS} more` : "";
  return `Problems VS Code reports ${where}:\n${lines.join("\n")}${more}`;
}

export function failedCommandText(failed: FailedCommand): string {
  return `The last command that failed in the terminal:\n$ ${failed.command}  (exit code ${failed.exitCode})\n\`\`\`\n${failed.output.trimEnd()}\n\`\`\``;
}

/** The last command of the terminal, asked for with @terminal. */
export function terminalText(command: FailedCommand): string {
  return `The last command of the developer's terminal:\n$ ${command.command}  (exit code ${command.exitCode})\n\`\`\`\n${command.output.trimEnd()}\n\`\`\``;
}

/** The changes not committed yet, asked for with @changes. */
export function changesText(diff: string): string {
  const cut = diff.length > MAX_CHANGES ? `${diff.slice(0, MAX_CHANGES)}\n… (cut here: it has ${diff.length} characters)` : diff;
  return diff.trim() ? `The changes of the project that are not committed yet:\n\`\`\`diff\n${cut.trimEnd()}\n\`\`\`` : "The project has no uncommitted changes.";
}

export function checkFailedText(failed: FailedCommand): string {
  return `The project check \`${failed.command}\` fails (exit code ${failed.exitCode}) after the changes. Fix the cause. Its output:\n\`\`\`\n${failed.output.trimEnd()}\n\`\`\``;
}

/** What a review found, to fix it. */
export function findingsText(findings: ReadonlyArray<{ path: string; line: number; severity: string; message: string }>): string {
  const lines = findings.map((f) => `- ${f.path}:${f.line} (${f.severity}): ${f.message.replace(/\s+/g, " ").trim()}`);
  return `A review of the code found this. Fix it and nothing else:\n${lines.join("\n").slice(0, 12_000)}`;
}

/** What the review of its own changes found, for the agent. */
export function selfReviewText(findings: Parameters<typeof findingsText>[0]): string {
  const lines = findings.map((f) => `- ${f.path}:${f.line} (${f.severity}): ${f.message.replace(/\s+/g, " ").trim()}`);
  return `Another model reviewed your changes and found this. Check each one: fix what is right, leave what is not, and say which in your final answer, together with what you did in the whole task.\n${lines.join("\n").slice(0, 12_000)}`;
}

/** The longest question or instruction sent: the server refuses more than 20,000 characters. */
export const MAX_TEXT = 19_000;
const MAX_CONVERSATION = 10_000;
const MAX_TURN = 3000;
const MIN_EXTRA = 200;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * What was said before in the chat, so "and why?" makes sense: the newest messages that fit in `room`,
 * oldest first. With `talkOnly`, without the changes asked for (a proposal already gets its earlier rounds,
 * and one that was discarded must not come back).
 */
export function conversationText(entries: readonly Entry[], room: number, talkOnly = false): string {
  const turns: string[] = [];
  const bad = badAnswers(entries);
  let asked = "";
  for (const entry of entries) {
    if (bad.has(entry)) {
      continue;
    }
    if (entry.role === "user") {
      asked = entry.mode;
      if (asked === "ask" || (!talkOnly && !["commit", "pr", "check"].includes(asked))) {
        turns.push(`Developer: ${clip(entry.text, MAX_TURN)}`);
      }
    } else if (entry.kind === "answer" && asked === "ask") {
      turns.push(`You: ${clip(entry.text, MAX_TURN)}`);
    } else if (entry.kind === "agent") {
      turns.push(`You worked on it and said: ${clip(entry.text, MAX_TURN)}`);
    } else if (entry.kind === "proposal" && !talkOnly) {
      turns.push(`You proposed changes to ${entry.files.map((f) => f.path).join(", ") || "no file"}: ${clip(entry.summary, 1000)}`);
    } else if (entry.kind === "review") {
      turns.push(`Your review: ${clip([entry.summary, ...entry.findings.map((f) => `- ${f.path}:${f.line} ${f.message}`)].join("\n"), MAX_TURN)}`);
    }
  }
  const head = "Earlier in this conversation, oldest first (the files sent are as they are now):";
  let left = Math.min(room, MAX_CONVERSATION) - head.length;
  const kept: string[] = [];
  for (const turn of turns.reverse()) {
    left -= turn.length + 2;
    if (left < 0) {
      break;
    }
    kept.unshift(turn);
  }
  return kept.length ? [head, ...kept].join("\n\n") : "";
}

/** What answered a message when the developer said it was no good: a model that reads it again tends to repeat it. */
function badAnswers(entries: readonly Entry[]): Set<Entry> {
  const bad = new Set<Entry>();
  let answers: Entry[] = [];
  for (const entry of entries) {
    if (entry.role === "user") {
      answers = [];
      continue;
    }
    answers.push(entry);
    if (answers.some((e) => "rating" in e && e.rating === false)) {
      answers.forEach((e) => bad.add(e));
    }
  }
  return bad;
}

/** What was wrong with the earlier answer to a message, by the buttons of the panel. */
const WRONG: Record<string, string> = {
  same: "It changed nothing, or it described a change without its code. Give the whole code of the change. If the code is already right, say so.",
  wrong: "It had mistakes. Look at the code again from the start, without taking for granted what you would answer first, and check your answer before you give it.",
  other: "It was not what was asked. Read the message again and do exactly that, and nothing else.",
  vague: "It was too general. Be specific: name the files and the lines, and give the code.",
};

/** With a message that is sent again because its answer was no good. The answer itself is not here: it would be repeated. */
export function againText(reason: string, said: string): string {
  const words = said.trim().slice(0, 2000);
  return ["You answered this message before, and the developer says that the answer was no good.", WRONG[reason] ?? "", words && `In their words: ${words}`].filter(Boolean).join(" ");
}

/** An earlier question and its answer, to make the change it describes. The server limits the instruction, so long ones are cut. */
export function answerText(question: string, answer: string): string {
  return `The developer asked:\n${question.slice(0, 2000)}\n\nYou answered:\n${answer.slice(0, 8000)}\n\nMake the change that answer describes. If it describes none, change nothing and say so in the summary.`;
}

/** Which of the files is open, so the model does not go on about the one of an earlier message. */
export function openFileText(relative: string | undefined): string {
  return relative ? `The developer has \`${relative}\` open: this message is about that file unless it names another one.` : "";
}

/** The instruction or question, then the extra context, separated so the model tells them apart. */
export function withContext(text: string, extras: string[]): string {
  const parts = extras.filter((e) => e.trim());
  return parts.length ? `${text}${SEPARATOR}${parts.join("\n\n")}` : text;
}

/** The extra context that fits: the first ones go before, and the one that does not fit is cut. */
export function fitExtras(extras: string[], room: number): string[] {
  const kept: string[] = [];
  let left = room - SEPARATOR.length;
  for (const extra of extras.filter((e) => e.trim())) {
    if (left < MIN_EXTRA) {
      break;
    }
    kept.push(clip(extra, left - 1));
    left -= extra.length + 2;
  }
  return kept;
}

/** What the developer wrote, without the extra context. */
export function withoutContext(text: string): string {
  return text.split(SEPARATOR)[0];
}

/**
 * Files a source file imports by a relative path (JavaScript, TypeScript, Python, C/C++ includes, CSS),
 * as paths relative to the repository. `exists` tells which candidates are real files.
 */
export function importedFiles(relative: string, content: string, exists: (relative: string) => boolean): string[] {
  const dir = path.posix.dirname(relative);
  const ext = path.posix.extname(relative).toLowerCase();
  const found: string[] = [];
  const add = (candidates: string[]) => {
    const hit = candidates.map((c) => path.posix.normalize(c)).find((c) => !c.startsWith("..") && exists(c));
    if (hit && hit !== relative && !found.includes(hit)) {
      found.push(hit);
    }
  };
  if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte"].includes(ext)) {
    const pattern = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g;
    for (const match of content.matchAll(pattern)) {
      const base = path.posix.join(dir, match[1]);
      const stem = base.replace(/\.(js|mjs|cjs|jsx)$/, "");
      add([base, ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue"].flatMap((e) => [stem + e, `${base}/index${e}`])]);
    }
  } else if (ext === ".py") {
    for (const match of content.matchAll(/^\s*from\s+(\.+)([\w.]*)\s+import\s+([\w, ]+)/gm)) {
      let base = dir;
      for (let i = 1; i < match[1].length; i++) {
        base = path.posix.dirname(base);
      }
      const module = match[2] ? path.posix.join(base, ...match[2].split(".")) : base;
      add([`${module}.py`, `${module}/__init__.py`, ...match[3].split(",").map((n) => `${path.posix.join(module, n.trim())}.py`)]);
    }
    for (const match of content.matchAll(/^\s*(?:from|import)\s+([\w.]+)/gm)) {
      const module = match[1].split(".");
      add([`${path.posix.join(dir, ...module)}.py`, `${module.join("/")}.py`, `src/${module.join("/")}.py`, `${module.join("/")}/__init__.py`]);
    }
  } else if ([".c", ".cc", ".cpp", ".h", ".hpp"].includes(ext)) {
    for (const match of content.matchAll(/^\s*#\s*include\s+"([^"]+)"/gm)) {
      add([path.posix.join(dir, match[1]), match[1]]);
    }
  } else if ([".css", ".scss", ".less"].includes(ext)) {
    for (const match of content.matchAll(/@(?:import|use)\s+["']([^"']+)["']/g)) {
      add([path.posix.join(dir, match[1]), path.posix.join(dir, `_${match[1]}.scss`), path.posix.join(dir, `${match[1]}.scss`)]);
    }
  }
  return found;
}

/** Words of some code worth looking up (identifiers, not keywords or short names), most used first. */
export function identifiers(code: string, max = 30): string[] {
  const counts = new Map<string, number>();
  for (const match of code.matchAll(/[A-Za-z_][A-Za-z0-9_]{2,}/g)) {
    const word = match[0];
    if (!KEYWORDS.has(word.toLowerCase())) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([word]) => word);
}

const KEYWORDS = new Set(("abstract and any args async await bool boolean break byte case catch char class const continue " +
  "def default del delete do double elif else enum except export extends false final finally float for foreach from func " +
  "function get global goto if implements import in instanceof int interface internal is lambda let long namespace new " +
  "none not null nullptr object or out override package pass private protected public raise readonly ref return sealed " +
  "self set short static string struct super switch this throw throws true try type typeof uint using var virtual void " +
  "volatile while with yield async await console log value result list dict str len print").split(" "));

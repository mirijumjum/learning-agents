import type { PlanStep } from "./agentTools";
import type { Finding } from "./models";

/** One message of the chat. Kept in the workspace, so it is still there after a reload. */
export type Entry =
  | { id: string; time: string; role: "user"; mode: string; text: string; files: string[]; /** The repository of the files. */ root?: string }
  | { id: string; time: string; role: "assistant"; kind: "answer"; text: string; streaming?: boolean; tokens?: number; /** What the model looked at in the project. */ looked?: string[] }
  | {
    id: string; time: string; role: "assistant"; kind: "proposal"; summary: string;
    /** Which conversation and round: only the latest round of the current conversation has live buttons. */
    conversation: number; round: number;
    files: Array<{ path: string; action: string; added: number; removed: number }>;
    looked?: string[];
    tokens?: number;
  }
  | {
    /** The agent at work: what it says, what it does and its plan. Its changes come in a proposal after it. */
    id: string; time: string; role: "assistant"; kind: "agent"; text: string; streaming?: boolean; looked: string[]; plan: PlanStep[]; tokens?: number;
    /** The command that is running now, and the end of its output. */
    live?: { command: string; output: string };
  }
  | { id: string; time: string; role: "assistant"; kind: "review"; source: string; summary: string; findings: Finding[]; root: string; tokens?: number; /** The findings whose fix was asked for. */ asked?: number[] }
  | { id: string; time: string; role: "assistant"; kind: "job"; job: string; prompt: string }
  | { id: string; time: string; role: "assistant"; kind: "check"; command: string; exitCode: number; output: string; /** Still running. */ streaming?: boolean }
  | { id: string; time: string; role: "assistant"; kind: "error" | "note"; text: string };

type Body<E> = E extends Entry ? Omit<E, "id" | "time"> : never;
export type NewEntry = Body<Entry>;

/** A conversation: its messages and a name (the first message, until it is renamed). */
export interface Thread {
  id: string;
  title: string;
  /** Renamed by hand: the first message no longer names it. */
  named?: boolean;
  created: string;
  updated: string;
  /** All it has used, also in messages that are no longer kept. */
  tokens?: number;
  entries: Entry[];
}

export interface Saved {
  version: 2;
  current: string;
  threads: Thread[];
}

export interface Match {
  thread: Thread;
  entry: Entry;
  snippet: string;
}

export const MAX_ENTRIES = 200;
export const MAX_THREADS = 50;

/** The text of a message, for titles, search and export. */
export function entryText(entry: Entry): string {
  if (entry.role === "user") {
    return entry.text;
  }
  switch (entry.kind) {
    case "answer":
    case "agent":
    case "error":
    case "note":
      return entry.text;
    case "proposal":
      return [entry.summary, ...entry.files.map((f) => f.path)].join("\n");
    case "review":
      return [entry.summary, ...entry.findings.map((f) => `${f.path}:${f.line} ${f.message}`)].join("\n");
    case "job":
      return entry.prompt;
    case "check":
      return `${entry.command}\n${entry.output}`;
  }
}

/** The conversations of a workspace, the current one first in importance; the newest are kept. */
export class ChatHistory {
  private threads: Thread[];
  private currentId: string;
  private counter = 0;

  constructor(saved: unknown, private readonly save: (data: Saved) => void, private readonly maxEntries = MAX_ENTRIES, private readonly maxThreads = MAX_THREADS) {
    this.threads = [];
    if (Array.isArray(saved)) {
      // Version 1 kept a single list of messages.
      const entries = (saved as Entry[]).filter(isEntry).slice(-maxEntries);
      if (entries.length) {
        this.threads.push(this.makeThread(entries));
      }
    } else if (saved && typeof saved === "object" && Array.isArray((saved as Saved).threads)) {
      for (const thread of (saved as Saved).threads) {
        if (thread && typeof thread.id === "string" && Array.isArray(thread.entries)) {
          this.threads.push({ ...thread, entries: thread.entries.filter((e) => isEntry(e) && !(e.role === "assistant" && e.kind === "check" && e.streaming)).map(notWriting).slice(-maxEntries) });
        }
      }
    }
    const current = (saved as Saved | undefined)?.current;
    this.currentId = this.threads.some((t) => t.id === current) ? current! : this.threads.at(-1)?.id ?? "";
    if (!this.currentId) {
      this.currentId = this.addThread().id;
    }
  }

  get current(): Thread {
    return this.threads.find((t) => t.id === this.currentId)!;
  }

  /** The messages of the current conversation. */
  get all(): readonly Entry[] {
    return this.current.entries;
  }

  /** Newest first. */
  get list(): readonly Thread[] {
    return [...this.threads].sort((a, b) => b.updated.localeCompare(a.updated));
  }

  /** Adds a message to a conversation: the current one, unless `threadId` names another that still exists. */
  add(entry: NewEntry, now = new Date(), threadId = this.currentId): Entry {
    const thread = this.threads.find((t) => t.id === threadId) ?? this.current;
    const full = { ...entry, id: this.newId(now), time: now.toISOString() } as Entry;
    thread.entries.push(full);
    if (thread.entries.length > this.maxEntries) {
      thread.entries.splice(0, thread.entries.length - this.maxEntries);
    }
    thread.updated = full.time;
    if (!thread.named && full.role === "user" && thread.entries.filter((e) => e.role === "user").length === 1) {
      thread.title = titleFrom(full.text);
    }
    this.persist();
    return full;
  }

  /** Changes a message (an answer that is still arriving). `persist` false saves later. */
  update(id: string, change: Partial<Entry>, persist = true): Entry | undefined {
    const entry = this.find(id);
    if (entry) {
      Object.assign(entry, change);
      if (persist) {
        this.persist();
      }
    }
    return entry;
  }

  /** Adds what a request used to its conversation. */
  spend(threadId: string, tokens: number): void {
    const thread = this.threads.find((t) => t.id === threadId);
    if (thread && tokens) {
      thread.tokens = (thread.tokens ?? 0) + tokens;
      this.persist();
    }
  }

  /** Drops a message (an answer that never arrived). */
  removeEntry(id: string): void {
    for (const thread of this.threads) {
      thread.entries = thread.entries.filter((e) => e.id !== id);
    }
    this.persist();
  }

  /** Drops a message of the open conversation and all that follows (it is going to be sent again). */
  removeFrom(id: string): void {
    const thread = this.current;
    const at = thread.entries.findIndex((e) => e.id === id);
    if (at >= 0) {
      thread.entries.splice(at);
      this.persist();
    }
  }

  find(id: string): Entry | undefined {
    for (const thread of this.threads) {
      const entry = thread.entries.find((e) => e.id === id);
      if (entry) {
        return entry;
      }
    }
    return undefined;
  }

  threadOf(entryId: string): Thread | undefined {
    return this.threads.find((t) => t.entries.some((e) => e.id === entryId));
  }

  /** Starts a conversation, unless the current one is still empty. */
  newThread(now = new Date()): Thread {
    if (this.current.entries.length === 0) {
      return this.current;
    }
    const thread = this.addThread(now);
    this.persist();
    return thread;
  }

  switchTo(id: string): boolean {
    if (!this.threads.some((t) => t.id === id)) {
      return false;
    }
    this.currentId = id;
    this.persist();
    return true;
  }

  rename(id: string, title: string): void {
    const thread = this.threads.find((t) => t.id === id);
    if (thread && title.trim()) {
      thread.title = title.trim().slice(0, 80);
      thread.named = true;
      this.persist();
    }
  }

  /** Deletes a conversation (the latest of the others becomes the current one). Returns it, to restore it. */
  remove(id: string): Thread | undefined {
    const thread = this.threads.find((t) => t.id === id);
    this.threads = this.threads.filter((t) => t.id !== id);
    if (this.currentId === id || this.threads.length === 0) {
      this.currentId = this.list[0]?.id ?? this.addThread().id;
    }
    this.persist();
    return thread;
  }

  /** Puts a deleted conversation back and opens it. */
  restore(thread: Thread): void {
    if (!this.threads.some((t) => t.id === thread.id)) {
      this.threads = this.threads.filter((t) => t.entries.length > 0 || t.named);
      this.threads.push(thread);
    }
    this.currentId = thread.id;
    this.persist();
  }

  clear(): void {
    this.threads = [];
    this.currentId = this.addThread().id;
    this.persist();
  }

  /** Messages that contain every word of the query (case and accents ignored), newest first. */
  search(query: string, limit = 50): Match[] {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) {
      return [];
    }
    const matches: Match[] = [];
    for (const thread of this.list) {
      for (const entry of [...thread.entries].reverse()) {
        const text = entryText(entry);
        const folded = fold(text);
        if (words.every((w) => folded.includes(w))) {
          const at = Math.max(0, folded.indexOf(words[0]) - 30);
          matches.push({ thread, entry, snippet: (at ? "…" : "") + text.slice(at, at + 120).replace(/\s+/g, " ") });
          if (matches.length >= limit) {
            return matches;
          }
        }
      }
    }
    return matches;
  }

  private addThread(now = new Date()): Thread {
    const thread = this.makeThread([], now);
    this.threads.push(thread);
    while (this.threads.length > this.maxThreads) {
      const oldest = this.list.at(-1)!;
      this.threads = this.threads.filter((t) => t.id !== oldest.id);
    }
    this.currentId = thread.id;
    return thread;
  }

  private makeThread(entries: Entry[], now = new Date()): Thread {
    const first = entries.find((e) => e.role === "user");
    const time = entries.at(-1)?.time ?? now.toISOString();
    return { id: this.newId(now), title: first ? titleFrom(first.text) : "", created: entries[0]?.time ?? time, updated: time, entries };
  }

  private newId(now: Date): string {
    return `${now.getTime().toString(36)}-${(this.counter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  private persist(): void {
    this.save({ version: 2, current: this.currentId, threads: this.threads });
  }
}

/** A conversation as Markdown, to keep it or paste it in a pull request. */
export function toMarkdown(thread: Thread, labels: { you: string; assistant: string; untitled: string }): string {
  const lines = [`# ${thread.title || labels.untitled}`, ""];
  for (const entry of thread.entries) {
    const when = entry.time.slice(0, 16).replace("T", " ");
    if (entry.role === "user") {
      lines.push(`## ${labels.you} · ${when}`, "", entry.text, "");
      if (entry.files.length) {
        lines.push(entry.files.map((f) => `\`${f}\``).join(", "), "");
      }
      continue;
    }
    lines.push(`## ${labels.assistant} · ${when}`, "");
    switch (entry.kind) {
      case "proposal":
        lines.push(entry.summary, "", ...entry.files.map((f) => `- \`${f.path}\` (${f.action}, +${f.added} −${f.removed})`), "");
        break;
      case "review":
        lines.push(entry.summary, "", ...entry.findings.map((f) => `- **${f.severity}** \`${f.path}:${f.line}\`: ${f.message}`), "");
        break;
      case "check":
        lines.push(`\`${entry.command}\` → ${entry.exitCode}`, "", "```", entry.output.trimEnd(), "```", "");
        break;
      case "job":
        lines.push(entry.prompt, "");
        break;
      default:
        lines.push(entry.text, "");
    }
  }
  return lines.join("\n");
}

function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** VS Code was closed while a message was being written: it will not go on. */
function notWriting(entry: Entry): Entry {
  return entry.role === "assistant" && "streaming" in entry && entry.streaming ? { ...entry, streaming: false, ...(entry.kind === "agent" && { live: undefined }) } : entry;
}

function isEntry(value: unknown): value is Entry {
  const entry = value as Entry | null;
  return Boolean(entry && typeof entry.id === "string" && typeof entry.time === "string" && (entry.role === "user" || entry.role === "assistant"));
}

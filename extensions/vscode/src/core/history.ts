import type { PlanStep } from "./agentTools";
import type { Finding, Selection } from "./models";
import type { AgentReport } from "./report";

/** One message of the chat. Kept in the workspace, so it is still there after a reload. */
export type Entry =
  | { id: string; time: string; role: "user"; mode: string; text: string; files: string[]; /** The repository of the files. */ root?: string; /** Written by a button ("Go on"), so it cannot be edited. */ fixed?: boolean }
  | { id: string; time: string; role: "assistant"; kind: "answer"; text: string; streaming?: boolean; tokens?: number; /** What the model looked at in the project. */ looked?: string[]; rating?: boolean }
  | {
    id: string; time: string; role: "assistant"; kind: "proposal"; summary: string;
    /** Which conversation and round: only the latest round of the current conversation has live buttons. */
    conversation: number; round: number;
    files: Array<{ path: string; action: string; added: number; removed: number; /** In bytes, if it is not text. */ size?: number }>;
    looked?: string[];
    tokens?: number;
    /** What the developer thinks of it: true is good, false is bad. */
    rating?: boolean;
  }
  | {
    /** The agent at work: what it says, what it does and its plan. Its changes come in a proposal after it. */
    id: string; time: string; role: "assistant"; kind: "agent"; text: string; streaming?: boolean; looked: string[]; plan: PlanStep[]; tokens?: number;
    /** The command that is running now, and the end of its output. */
    live?: { command: string; output: string };
    /** The moments it can go back to, by what it had just done (see SavedRun.points). */
    points?: string[];
    /** What the developer said while it worked, and whether it has read it. */
    said?: Array<{ text: string; read: boolean }>;
    /** What was checked and what to look at, when it finishes with changes. */
    report?: AgentReport;
    rating?: boolean;
  }
  | { id: string; time: string; role: "assistant"; kind: "review"; source: string; summary: string; findings: Finding[]; root: string; tokens?: number; /** The findings whose fix was asked for. */ asked?: number[]; rating?: boolean }
  | { id: string; time: string; role: "assistant"; kind: "check"; command: string; exitCode: number; output: string; /** Still running. */ streaming?: boolean }
  | { id: string; time: string; role: "assistant"; kind: "error" | "note"; text: string };

type Body<E> = E extends Entry ? Omit<E, "id" | "time"> : never;
export type NewEntry = Body<Entry>;

/** A task for the agent that waits its turn. The files are read when it starts. */
export interface WaitingTask {
  since: number;
  text: string;
  /** With the extra context, as the model gets it. */
  full: string;
  root: string;
  files: string[];
  selection?: Selection;
  active?: string;
}

/** A conversation: its messages and a name (the first message, until it is renamed). */
export interface Thread {
  id: string;
  /** A task of the Agent tab, instead of a chat. */
  agent?: boolean;
  waiting?: WaitingTask;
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
    case "check":
      return `${entry.command}\n${entry.output}`;
  }
}

/** The conversations of a workspace, the current one first in importance; the newest are kept. */
export class ChatHistory {
  private threads: Thread[];
  private currentId: string;
  private lastChatId = "";
  private counter = 0;

  constructor(saved: unknown, private readonly save: (data: Saved) => void, private readonly maxEntries = MAX_ENTRIES, private readonly maxThreads = MAX_THREADS) {
    this.threads = [];
    if (Array.isArray(saved)) {
      // Version 1 kept a single list of messages.
      const entries = (saved as Entry[]).filter(isEntry).map(upToDate).slice(-maxEntries);
      if (entries.length) {
        this.threads.push(this.makeThread(entries));
      }
    } else if (saved && typeof saved === "object" && Array.isArray((saved as Saved).threads)) {
      for (const thread of (saved as Saved).threads) {
        if (thread && typeof thread.id === "string" && Array.isArray(thread.entries)) {
          const agent = thread.agent ?? isTask(thread.entries);
          this.threads.push({ ...thread, ...(agent && { agent }), entries: thread.entries.filter((e) => isEntry(e) && !(e.role === "assistant" && e.kind === "check" && e.streaming)).map(upToDate).map(notWriting).slice(-maxEntries) });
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

  /** The conversations of the Chat tab. */
  get chats(): readonly Thread[] {
    return this.list.filter((t) => !t.agent);
  }

  /** The tasks of the Agent tab. An empty one is where the next task is being written. */
  get agentTasks(): readonly Thread[] {
    return this.list.filter((t) => t.agent && t.entries.length > 0);
  }

  get(id: string): Thread | undefined {
    return this.threads.find((t) => t.id === id);
  }

  /** Leaves a task waiting its turn, or takes it out of the queue. */
  setWaiting(id: string, waiting: WaitingTask | undefined): void {
    const thread = this.get(id);
    if (thread) {
      thread.waiting = waiting;
      this.persist();
    }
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

  /** Opens a new conversation (of the same tab as the current one), or one that is still empty. */
  newThread(now = new Date(), agent = Boolean(this.current.agent)): Thread {
    const empty = [this.current, ...this.threads].find((t) => Boolean(t.agent) === agent && t.entries.length === 0);
    if (empty) {
      this.open(empty.id);
    }
    const thread = empty ?? this.addThread(now, agent);
    this.persist();
    return thread;
  }

  switchTo(id: string): boolean {
    if (!this.get(id)) {
      return false;
    }
    this.open(id);
    this.persist();
    return true;
  }

  /** Back to the chat that was open before the Agent tab. */
  switchToChat(): void {
    if (this.current.agent) {
      const chat = this.get(this.lastChatId) ?? this.chats[0];
      if (chat) {
        this.switchTo(chat.id);
      } else {
        this.newThread(new Date(), false);
      }
    }
  }

  private open(id: string): void {
    if (!this.get(this.currentId)?.agent) {
      this.lastChatId = this.currentId;
    }
    this.currentId = id;
  }

  rename(id: string, title: string): void {
    const thread = this.threads.find((t) => t.id === id);
    if (thread && title.trim()) {
      thread.title = title.trim().slice(0, 80);
      thread.named = true;
      this.persist();
    }
  }

  /** Deletes a conversation: the latest chat becomes the current one, or the list of tasks. Returns it, to restore it. */
  remove(id: string): Thread | undefined {
    const thread = this.get(id);
    this.threads = this.threads.filter((t) => t.id !== id);
    if (this.currentId === id || this.threads.length === 0) {
      const next = thread?.agent ? this.threads.find((t) => t.agent && !t.entries.length) : this.chats[0];
      this.currentId = next?.id ?? this.addThread(new Date(), Boolean(thread?.agent)).id;
    }
    this.persist();
    return thread;
  }

  /** Puts a deleted conversation back and opens it. */
  restore(thread: Thread): void {
    if (!this.get(thread.id)) {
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

  private addThread(now = new Date(), agent = false): Thread {
    const thread = { ...this.makeThread([], now), ...(agent && { agent }) };
    this.threads.push(thread);
    while (this.threads.length > this.maxThreads && this.threads.some((t) => !t.waiting && t.id !== thread.id)) {
      const oldest = [...this.list].reverse().find((t) => !t.waiting && t.id !== thread.id)!;
      this.threads = this.threads.filter((t) => t.id !== oldest.id);
    }
    this.open(thread.id);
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
        lines.push(entry.summary, "", ...entry.files.map((f) => `- \`${f.path}\` (${f.action}${f.size === undefined ? `, +${f.added} −${f.removed}` : ""})`), "");
        break;
      case "review":
        lines.push(entry.summary, "", ...entry.findings.map((f) => `- **${f.severity}** \`${f.path}:${f.line}\`: ${f.message}`), "");
        break;
      case "check":
        lines.push(`\`${entry.command}\` → ${entry.exitCode}`, "", "```", entry.output.trimEnd(), "```", "");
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

/** The full tasks of the server were once followed from here: what was said of them is kept as text. */
function upToDate(entry: Entry): Entry {
  const { id, time, kind, mode, prompt } = entry as { id: string; time: string; kind?: string; mode?: string; prompt?: string };
  if (kind === "job") {
    return { id, time, role: "assistant", kind: "answer", text: prompt ?? "" };
  }
  return mode === "job" ? { ...entry, mode: "agent" } as Entry : entry;
}

/** VS Code was closed while a message was being written: it will not go on. */
function notWriting(entry: Entry): Entry {
  return entry.role === "assistant" && "streaming" in entry && entry.streaming ? { ...entry, streaming: false, ...(entry.kind === "agent" && { live: undefined }) } : entry;
}

/** Conversations of before the Agent tab: those that began with a task belong there. */
function isTask(entries: readonly Entry[]): boolean {
  const first = entries.find((e) => e?.role === "user");
  return first?.role === "user" && (first.mode === "agent" || first.mode === "job");
}

function isEntry(value: unknown): value is Entry {
  const entry = value as Entry | null;
  return Boolean(entry && typeof entry.id === "string" && typeof entry.time === "string" && (entry.role === "user" || entry.role === "assistant"));
}

// The files named in the messages of the chat: which ones exist, and opening them with a click.
import * as fs from "node:fs";
import type { ContextFiles } from "./contextFiles";
import type { ChatHistory, Entry } from "./core/history";
import { t } from "./core/i18n";
import { findLinks, resolveLink } from "./core/links";
import { toFull } from "./core/workspace";
import { openAtLine } from "./editorOps";

export class ChatLinks {
  /** The names found in each message, looked for once per message sent (it reads the disk). */
  private readonly found = new Map<string, string[]>();

  constructor(private readonly history: ChatHistory, private readonly context: ContextFiles) {}

  /** Files may have come and gone. */
  forget(): void {
    this.found.clear();
  }

  /** The repository and the attached files of the message an entry belongs to, to look up the files it names. */
  private filesOf(entry: Entry): { known: string[]; exists: (relative: string) => boolean; root: string } | undefined {
    const all = this.history.all;
    const question = all.slice(0, all.findIndex((e) => e.id === entry.id) + 1).reverse().find((e) => e.role === "user");
    const own = entry.role === "assistant" && entry.kind === "review" ? entry.root : undefined;
    const root = own ?? (question?.role === "user" ? question.root : undefined) ?? this.context.anyRoot;
    if (!root) {
      return undefined;
    }
    const exists = (relative: string) => {
      try {
        return fs.statSync(toFull(root, relative)).isFile();
      } catch {
        return false; // no such file, or not one of the repository
      }
    };
    return { root, exists, known: question?.role === "user" ? question.files : [] };
  }

  /** The names in a message that open a file. */
  of(entry: Entry): string[] {
    const known = this.found.get(entry.id);
    if (known) {
      return known;
    }
    const text = entry.role === "user" ? "" : entry.kind === "answer" || entry.kind === "agent" ? entry.text : entry.kind === "proposal" || entry.kind === "review" ? entry.summary : "";
    const files = entry.role === "user" ? entry.files : [];
    const where = text || files.length ? this.filesOf(entry) : undefined;
    const links = where ? (files.length ? files.filter(where.exists) : findLinks(text, where.known, where.exists)) : [];
    this.found.set(entry.id, links);
    return links;
  }

  /** Opens a file named in a message, at its line. */
  async open(entryId: string, text: string): Promise<void> {
    const entry = this.history.find(entryId);
    const where = entry && this.filesOf(entry);
    if (!where) {
      return;
    }
    const link = resolveLink(text, where.known, where.exists);
    if (!link) {
      throw new Error(t("{0} is no longer there.", text));
    }
    await openAtLine(where.root, link.path, link.line);
  }
}

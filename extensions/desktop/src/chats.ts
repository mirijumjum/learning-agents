// The conversations about a folder, each in a file of this user's.
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Entry } from "../../vscode/src/core/history";
import type { Item } from "./conversation";

export interface Chat {
  id: string;
  title: string;
  updated: string;
  /** What is seen. */
  items: Item[];
  /** What the model is told of it. */
  entries: Entry[];
}

const MAX_CHATS = 50;
const MAX_TITLE = 60;

export class Chats {
  /** The newest first. */
  readonly all: Chat[] = [];
  private readonly folder: string;

  constructor(data: string, root: string) {
    const known = process.platform === "win32" ? root.toLowerCase() : root;
    this.folder = path.join(data, "conversations", createHash("sha256").update(known).digest("hex").slice(0, 16));
    for (const name of fs.existsSync(this.folder) ? fs.readdirSync(this.folder).filter((n) => n.endsWith(".json")) : []) {
      try {
        const chat = JSON.parse(fs.readFileSync(path.join(this.folder, name), "utf8")) as Chat;
        if (`${chat.id}.json` === name && Array.isArray(chat.items) && Array.isArray(chat.entries)) {
          this.all.push(chat);
        }
      } catch {
        // half written or not ours: the others still open
      }
    }
    this.sort();
  }

  create(text: string): Chat {
    const line = text.trim().split("\n")[0];
    const chat = { id: randomUUID(), title: line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE)}…` : line, updated: "", items: [], entries: [] };
    this.all.push(chat);
    return chat;
  }

  save(chat: Chat): void {
    chat.updated = new Date().toISOString();
    this.sort();
    fs.mkdirSync(this.folder, { recursive: true });
    const file = this.file(chat);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(chat));
    fs.renameSync(`${file}.tmp`, file); // whole or not at all
    this.all.slice(MAX_CHATS).forEach((old) => this.delete(old));
  }

  delete(chat: Chat): void {
    this.all.splice(this.all.indexOf(chat), 1);
    fs.rmSync(this.file(chat), { force: true });
  }

  private file(chat: Chat): string {
    return path.join(this.folder, `${chat.id}.json`);
  }

  private sort(): void {
    this.all.sort((a, b) => b.updated.localeCompare(a.updated));
  }
}

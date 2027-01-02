// What the window does, without knowing that it is one: it takes what the page asks for and tells it what to show.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Connection, connect } from "../../vscode/src/cli/connect";
import { Session, namedFiles } from "../../vscode/src/cli/session";
import type { Mode } from "../../vscode/src/cli/ui";
import { t } from "../../vscode/src/core/i18n";
import { ApiError } from "../../vscode/src/core/serverClient";
import { Chat, Chats } from "./chats";
import { Conversation, Item, Now } from "./conversation";
import type { Settings } from "./settings";

const DEFAULT_URL = "http://127.0.0.1:8080";
/** More names than these do not help to find one. */
const MAX_FILES = 5000;

/** What the page asks for. */
export type Request =
  | { type: "ready" | "pickFolder" | "new" | "stop" | "cancelConnect" }
  | { type: "folder"; path: string }
  | { type: "connect"; url: string; token: string; demo: boolean }
  | { type: "open" | "delete"; id: string }
  | { type: "send"; mode: Mode; text: string }
  | { type: "choose"; id: number; key: string };

export interface State extends Now {
  folder?: string;
  folders: string[];
  url: string;
  hasToken: boolean;
  /** Who answers. Undefined: it is not connected. */
  model?: string;
  connecting: boolean;
  /** What is wrong with the connection, or what it is waiting for. */
  connection: string;
  chats: Array<Pick<Chat, "id" | "title" | "updated">>;
  current?: string;
  running: boolean;
}

/** What the page is told. */
export type Event =
  | { type: "state"; state: State }
  | { type: "items"; items: Item[] }
  | { type: "item"; item: Item }
  | { type: "piece"; text: string }
  | { type: "files"; files: string[] };

export interface Host {
  data: string;
  show(event: Event): void;
  pickFolder(): Promise<string | undefined>;
  /** Asks before something that cannot be undone. */
  sure(question: string, yes: string): Promise<boolean>;
  /** Somebody is needed, and may be looking at something else. */
  call(): void;
}

export class Desk {
  private connection: Connection | undefined;
  private connecting: AbortController | undefined;
  private about = "";
  private root: string | undefined;
  private chats: Chats | undefined;
  private chat: Chat | undefined;
  private talk = this.listen([]);
  private task: AbortController | undefined;
  /** What was allowed for good, by folder: until the program ends. */
  private readonly allowed = new Map<string, Set<string>>();
  private asked = 0;
  private stale = false;

  constructor(private readonly host: Host, private readonly settings: Settings, private readonly first?: string) {}

  /** A task is being done, and would be lost. */
  get running(): boolean {
    return this.task !== undefined;
  }

  async handle(request: Request): Promise<void> {
    switch (request.type) {
      case "ready":
        return this.ready();
      case "pickFolder": {
        const folder = this.running ? undefined : await this.host.pickFolder();
        return folder ? this.openFolder(folder) : undefined;
      }
      case "folder":
        return this.settings.folders.includes(request.path) ? this.openFolder(request.path) : undefined;
      case "connect":
        return this.connect(String(request.url).trim() || DEFAULT_URL, String(request.token).trim(), request.demo === true);
      case "cancelConnect":
        return this.connecting?.abort();
      case "new":
        return this.openChat(undefined);
      case "open":
        return this.openChat(this.find(request.id));
      case "delete":
        return this.delete(this.find(request.id));
      case "send":
        return this.send(request.mode === "code" ? "code" : "chat", String(request.text).trim());
      case "stop":
        return this.task?.abort();
      case "choose":
        return this.talk.choice(request.id, request.key);
    }
  }

  private async ready(): Promise<void> {
    const folder = this.root ?? this.first ?? this.settings.folders[0];
    if (!this.root && folder && fs.existsSync(folder)) {
      await this.openFolder(folder);
    } else {
      this.host.show({ type: "items", items: this.talk.items });
      this.tell();
    }
    if (!this.connection && !this.connecting && (this.settings.demo || this.settings.url)) {
      await this.connect(this.settings.url ?? DEFAULT_URL, "", this.settings.demo);
    }
  }

  private async openFolder(folder: string): Promise<void> {
    if (this.running) {
      return;
    }
    const root = path.resolve(folder);
    if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      this.about = t("The folder {0} is no longer there.", root);
      return this.tell();
    }
    if (root === path.parse(root).root || root === os.homedir()) {
      this.about = t("Choose the folder of one project, not the whole disk or all your files.");
      return this.tell();
    }
    this.about = "";
    this.root = root;
    this.settings.opened(root);
    this.chats = new Chats(this.host.data, root);
    this.openChat(undefined);
    await this.listFiles();
  }

  /** Those that can be named with "@". */
  private async listFiles(): Promise<void> {
    const { root } = this;
    if (!root) {
      return;
    }
    const files = await namedFiles(root).catch((): string[] => []);
    if (root === this.root) {
      this.host.show({ type: "files", files: files.slice(0, MAX_FILES) });
    }
  }

  private async connect(url: string, token: string, demo: boolean): Promise<void> {
    if (this.running || this.connecting) {
      return;
    }
    const attempt = new AbortController();
    this.connecting = attempt;
    this.connection = undefined;
    this.about = "";
    this.tell();
    const told = { // while it connects, in its place; later, in the conversation
      note: (text: string) => {
        if (this.connecting) {
          this.about = text;
          this.tell();
        } else {
          this.talk.note(text);
        }
      },
      say: () => undefined,
    };
    try {
      this.settings.server(url, demo, token || undefined);
      const given = this.settings.token;
      this.connection = await connect(url, demo, told, { ...(given && { apiToken: given }), store: this.settings, signal: attempt.signal });
      this.about = "";
    } catch (error) {
      this.about = attempt.signal.aborted ? "" : messageOf(error);
    } finally {
      this.connecting = undefined;
      this.tell();
    }
  }

  private find(id: string): Chat | undefined {
    return this.chats?.all.find((chat) => chat.id === id);
  }

  private openChat(chat: Chat | undefined): void {
    if (this.running) {
      return;
    }
    this.chat = chat;
    this.talk = this.listen(chat?.items ?? []);
    this.host.show({ type: "items", items: this.talk.items });
    this.tell();
  }

  private async delete(chat: Chat | undefined): Promise<void> {
    if (!chat || this.running || !(await this.host.sure(t("Delete this conversation? It cannot be undone."), t("Delete"))) || this.running) {
      return;
    }
    this.chats!.delete(chat);
    if (chat === this.chat) {
      this.openChat(undefined);
    } else {
      this.tell();
    }
  }

  private async send(mode: Mode, text: string): Promise<void> {
    const { root, chats, connection } = this;
    if (!text || !root || !chats || !connection || this.running) {
      return;
    }
    const task = new AbortController();
    this.task = task;
    if (!this.chat) {
      this.chat = chats.create(text);
      this.talk = this.listen(this.chat.items);
    }
    const { chat, talk } = this;
    talk.user(mode, text);
    if (!this.allowed.has(root)) {
      this.allowed.set(root, new Set());
    }
    try {
      chats.save(chat);
      await new Session(root, connection, talk, chat.entries, this.allowed.get(root)).send({ mode, text }, task.signal);
    } catch (error) {
      talk.error(task.signal.aborted ? t("Cancelled.") : messageOf(error));
      if (error instanceof ApiError && (error.status === 0 || error.status === 401)) {
        talk.note(t("Look at the connection, at the bottom left."));
      }
    } finally {
      talk.working(undefined);
      this.task = undefined;
      try {
        chats.save(chat);
      } catch (error) { // the disk is full, or the file is taken: what was said is still on the screen
        talk.error(t("The conversation could not be saved: {0}", messageOf(error)));
      }
      this.tell();
    }
    await this.listFiles(); // there may be new ones
  }

  private listen(items: Item[]): Conversation {
    return new Conversation(items, (change) => {
      if (change.type === "now") {
        const id = this.talk.now.question?.id ?? 0;
        if (id && id !== this.asked) {
          this.host.call();
        }
        this.asked = id;
        this.tell();
      } else {
        this.host.show(change);
      }
    });
  }

  /** Several changes at once are told once. */
  private tell(): void {
    if (!this.stale) {
      this.stale = true;
      queueMicrotask(() => {
        this.stale = false;
        this.host.show({ type: "state", state: this.state() });
      });
    }
  }

  private state(): State {
    const { settings } = this;
    return {
      ...this.talk.now, folder: this.root, folders: settings.folders, url: settings.url ?? DEFAULT_URL, hasToken: settings.token !== undefined,
      model: this.connection?.model, connecting: this.connecting !== undefined, connection: this.about,
      chats: (this.chats?.all ?? []).map(({ id, title, updated }) => ({ id, title, updated })), current: this.chat?.id, running: this.running,
    };
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

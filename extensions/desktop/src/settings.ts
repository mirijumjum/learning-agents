// What is remembered between one day and the next: the server, the folders and, sealed by the operating system, the keys.
import * as fs from "node:fs";
import * as path from "node:path";
import type { SecretStore } from "../../vscode/src/core/signInSession";

/** Encrypts with a key only this user of this computer has. Undefined: it cannot be done here, so nothing is kept. */
export interface Seal {
  close(text: string): string | undefined;
  open(sealed: string): string | undefined;
}

interface Saved {
  url?: string;
  demo?: boolean;
  /** The newest first. */
  folders: string[];
  secrets: Record<string, string>;
}

const TOKEN = "token";
const MAX_FOLDERS = 8;

export class Settings implements SecretStore {
  private readonly saved: Saved = { folders: [], secrets: {} };
  private readonly file: string;
  /** Those that could not be sealed: until the program ends. */
  private readonly loose = new Map<string, string>();

  constructor(data: string, private readonly seal: Seal) {
    this.file = path.join(data, "patogramer.json");
    try {
      Object.assign(this.saved, JSON.parse(fs.readFileSync(this.file, "utf8")));
    } catch {
      // the first time
    }
  }

  get url(): string | undefined {
    return this.saved.url;
  }

  get demo(): boolean {
    return this.saved.demo ?? false;
  }

  get folders(): string[] {
    return this.saved.folders;
  }

  get token(): string | undefined {
    return this.read(TOKEN);
  }

  /** A token is for one server: another address does not get it. */
  server(url: string, demo: boolean, token: string | undefined): void {
    const same = url === this.saved.url;
    this.saved.demo = demo;
    if (!demo) {
      this.saved.url = url;
      if (token || !same) {
        this.write(TOKEN, token);
      }
    }
    this.keep();
  }

  opened(folder: string): void {
    this.saved.folders = [folder, ...this.saved.folders.filter((f) => f !== folder)].slice(0, MAX_FOLDERS);
    this.keep();
  }

  async get(key: string): Promise<string | undefined> {
    return this.read(key);
  }

  async store(key: string, value: string): Promise<void> {
    this.write(key, value);
    this.keep();
  }

  async delete(key: string): Promise<void> {
    this.write(key, undefined);
    this.keep();
  }

  private read(key: string): string | undefined {
    const sealed = this.saved.secrets[key];
    return this.loose.get(key) ?? (sealed && this.seal.open(sealed));
  }

  private write(key: string, value: string | undefined): void {
    delete this.saved.secrets[key];
    this.loose.delete(key);
    const sealed = value && this.seal.close(value);
    if (sealed) {
      this.saved.secrets[key] = sealed;
    } else if (value) {
      this.loose.set(key, value);
    }
  }

  private keep(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.saved, null, 2));
  }
}

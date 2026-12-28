// The notice of a new version of the extension. The server says which came with it: nothing is asked to anybody else.
import type { Releases } from "./models";
import { isLoopback } from "./serverClient";

export interface NewVersion {
  version: string;
  notes: string[];
  /** Where to download it, if the company says so. */
  url: string;
}

/** Whether version `a` is later than `b` ("0.16.0" and "0.15.2"). */
export function isNewer(a: string, b: string): boolean {
  const numbers = (version: string) => version.split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const [mine, other] = [numbers(a), numbers(b)];
  const at = mine.findIndex((n, i) => n !== (other[i] ?? 0));
  return at >= 0 && mine[at] > (other[at] ?? 0);
}

/** The version to tell the developer about, unless they have it or already said "not now" to it. */
export function newVersion(releases: Releases | undefined, installed: string, dismissed: string | undefined, language: string): NewVersion | undefined {
  const latest = releases?.vscode;
  if (!latest || !isNewer(latest.version, installed) || latest.version === dismissed) {
    return undefined;
  }
  return { version: latest.version, notes: latest.notes[language] ?? latest.notes.en ?? [], url: safeLink(releases.url) };
}

/** An address that can be opened in the browser, or nothing. */
function safeLink(address: string | undefined): string {
  try {
    const url = new URL(address ?? "");
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url)) ? url.href : "";
  } catch {
    return "";
  }
}

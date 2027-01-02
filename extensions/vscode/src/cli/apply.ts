// Puts what the agent did in its copy into the developer's files.
import * as fs from "node:fs";
import * as path from "node:path";
import { DocumentChange, readBytes, sameBytes } from "../core/documents";
import { decode, encode } from "../core/encoding";
import { WorkChange, mergeChanges } from "../core/workCopy";
import { matchLineEndings, normalize, toFull } from "../core/workspace";

const MARK = "\uFEFF";

/** Writes the changes. Returns the files left as they are, because the developer changed the same meanwhile. */
export async function applyChanges(root: string, changes: WorkChange[], documents: DocumentChange[]): Promise<string[]> {
  const clashes: string[] = [];
  for (const change of changes) {
    if (!(await applyText(toFull(root, change.path), change))) {
      clashes.push(change.path);
    }
  }
  for (const document of documents) {
    const full = toFull(root, document.path);
    if (sameBytes(readBytes(full), document.before)) {
      put(full, document.after);
    } else {
      clashes.push(document.path);
    }
  }
  return clashes;
}

async function applyText(full: string, { before, after }: WorkChange): Promise<boolean> {
  const raw = readBytes(full);
  const found = raw && decode(raw);
  if (raw && !found) {
    return false;
  }
  const current = found && normalize(found.text).replace(MARK, "");
  let content = after;
  if (current !== before) {
    content = current !== undefined && before !== undefined && after !== undefined ? await mergeChanges(current, before, after) : undefined;
    if (content === undefined) {
      return false;
    }
  }
  const mark = found?.text.startsWith(MARK) ? MARK : "";
  put(full, content === undefined ? undefined : encode(mark + matchLineEndings(content, found?.text), found?.old ?? false));
  return true;
}

function put(full: string, bytes: Buffer | undefined): void {
  if (!bytes) {
    fs.rmSync(full, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, bytes);
}

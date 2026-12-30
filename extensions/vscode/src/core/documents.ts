// Files that are not text and that the agent may deliver all the same: documents, spreadsheets, presentations, pictures...
// They go whole, byte by byte: there is nothing to compare line by line. Only known formats, so what a build leaves behind
// is not taken for a result, and none that can carry programs inside (macros), because they are opened to look at them.
import * as fs from "node:fs";
import type { ChangeAction } from "./models";

export const MAX_DOCUMENT_BYTES = 25_000_000;

const FORMATS = /\.(pdf|docx|xlsx|pptx|odt|ods|odp|epub|png|jpe?g|gif|webp|bmp|ico|tiff?|mp3|wav|ogg|mp4|webm|ttf|otf|woff2?)$/i;
const PICTURES = /\.(png|jpe?g|gif|webp|bmp|ico)$/i;
/** Text, but often too large to be shown as a change. */
const TABLES = /\.(csv|tsv)$/i;

export interface DocumentChange {
  path: string;
  action: ChangeAction;
  /** The file as it was, and as it is left. Undefined: there is none. */
  before: Buffer | undefined;
  after: Buffer | undefined;
}

/** Never handled as text, even if it looks like it: some PDF files are only letters, and other line endings break them. */
export const isDocument = (path: string) => FORMATS.test(path);

/** Whether a file that cannot be shown as text may be delivered whole. */
export const canDeliver = (path: string) => FORMATS.test(path) || TABLES.test(path);

/** The editor can show it by itself. */
export const isPicture = (path: string) => PICTURES.test(path);

/** The bytes of a file, or undefined if there is none. Links are not followed. */
export function readBytes(fullPath: string): Buffer | undefined {
  return fs.lstatSync(fullPath, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(fullPath) : undefined;
}

export const sameBytes = (one: Buffer | undefined, other: Buffer | undefined) => (one && other ? one.equals(other) : one === other);

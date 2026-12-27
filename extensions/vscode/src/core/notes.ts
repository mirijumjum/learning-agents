// Lasting facts about the project that the agent wrote down ("here we use xUnit"), one per line. They go with every
// message. They are kept in the repository, so the team shares them and can edit them.
import * as fs from "node:fs";
import * as path from "node:path";
import { GUIDE_FOLDER } from "./workspace";

export const NOTES_FILE = `${GUIDE_FOLDER}/notes.md`;
const TITLE = "# What Patogramer should remember about this project";
const MAX_NOTES = 8000;

export function readProjectNotes(root: string): string {
  try {
    return fs.readFileSync(path.join(root, NOTES_FILE), "utf8").slice(0, MAX_NOTES).trim();
  } catch {
    return "";
  }
}

/** Adds a note, unless it is already there. */
export function addProjectNote(root: string, note: string): void {
  const line = `- ${note.replace(/\s+/g, " ").trim().slice(0, 500)}`;
  const before = readProjectNotes(root) || TITLE;
  if (!before.split("\n").includes(line)) {
    fs.mkdirSync(path.join(root, GUIDE_FOLDER), { recursive: true });
    fs.writeFileSync(path.join(root, NOTES_FILE), `${before}${before.startsWith(TITLE) && before !== TITLE ? "\n" : "\n\n"}${line}\n`);
  }
}

/** The file, made if it is not there, for the developer to edit. */
export function notesFile(root: string): string {
  const full = path.join(root, NOTES_FILE);
  if (!fs.existsSync(full)) {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, `${TITLE}\n\n`);
  }
  return full;
}

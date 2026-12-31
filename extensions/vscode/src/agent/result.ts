// What the agent leaves when it ends, over the files as the developer has them now.
import * as vscode from "vscode";
import { DocumentChange, readBytes, sameBytes } from "../core/documents";
import type { SourceFile } from "../core/models";
import { AgentReport, checksOf, notesOf, reportOf, Work } from "../core/report";
import { mergeChanges, WorkChange, WorkCopy } from "../core/workCopy";
import { toFull } from "../core/workspace";
import { readProject } from "../editorOps";

/** What the agent leaves: the changes for the developer to decide, and how sure they can be of them. */
export interface AgentResult {
  summary: string;
  /** The files as the developer has them now, and as the agent leaves them. */
  files: SourceFile[];
  changes: Array<{ path: string; content: string | undefined }>;
  /** What it leaves that is not text, over what the developer has now. */
  documents: DocumentChange[];
  /** The check passes. Without one, nothing says that it works: the developer decides. */
  sound: boolean;
  tokens: number;
  /** It stopped half way: there may be changes all the same. */
  failure: unknown;
  report?: AgentReport;
}

/** The changes, over the files as the developer has them now (they may have gone on working meanwhile). */
export async function collect(root: string, copy: WorkCopy, base: Omit<AgentResult, "files" | "changes" | "documents" | "report">, tried?: Pick<Work, "check" | "proof" | "review">): Promise<AgentResult> {
  const { changes, documents, skipped } = await copy.changes();
  const files: SourceFile[] = [];
  const wanted: AgentResult["changes"] = [];
  const clashes: string[] = [];
  for (const change of changes) {
    const current = await readProject(vscode.Uri.file(toFull(root, change.path)));
    if (current !== undefined) {
      files.push({ path: change.path, content: current });
    }
    const merged = await mergeWith(current, change);
    wanted.push({ path: change.path, content: merged.content });
    if (merged.clash) {
      clashes.push(change.path);
    }
  }
  const whole = documents.flatMap((document) => {
    const current = readBytes(toFull(root, document.path));
    if (sameBytes(current, document.after)) {
      return []; // the developer already has it
    }
    if (!sameBytes(current, document.before)) {
      clashes.push(document.path);
    }
    return [{ ...document, before: current, action: document.after === undefined ? "delete" as const : current ? "modify" as const : "create" as const }];
  });
  const notes = [base.summary, tried ? checksOf(tried).map((c) => c.text).join(" ") : "", ...notesOf({ clashes, skipped })];
  return {
    ...base, files, changes: wanted, documents: whole, summary: notes.filter(Boolean).join("\n\n"), sound: base.sound && !clashes.length,
    report: tried && reportOf({ ...tried, changes, documents: whole.map((d) => d.path), clashes, skipped }),
  };
}

/** A change of the copy put into the file as it is now. If it does not fit, that of the agent wins, and it is said. */
export async function mergeWith(current: string | undefined, { before, after }: WorkChange): Promise<{ content: string | undefined; clash: boolean }> {
  const same = (current === undefined) === (before === undefined) && (current ?? "").replace(/\r\n/g, "\n") === (before ?? "");
  if (same) {
    return { content: after, clash: false };
  }
  const merged = current !== undefined && before !== undefined && after !== undefined ? await mergeChanges(current, before, after) : undefined;
  return merged === undefined ? { content: after, clash: true } : { content: merged, clash: false };
}

// What a task of the agent starts from.
import * as vscode from "vscode";
import { Memory } from "../core/agentLoop";
import { PlanStep } from "../core/agentTools";
import type { SourceFile, ToolStep } from "../core/models";
import type { SavedRun } from "../core/savedRuns";
import { toFull } from "../core/workspace";
import { readProject } from "../editorOps";
import { goesOn, madeAgain } from "./prompts";
import { mergeWith } from "./result";

/** What the agent starts from: a new message, or a run that stopped. */
export interface Start {
  root: string;
  task: string;
  question: string;
  files: SourceFile[];
  selection?: SavedRun["selection"];
  guide?: string;
  active?: string;
  /** Changes it goes on from: of this chat, still to be decided, or its own of an earlier time. */
  proposed: Wanted[];
  steps: ToolStep[];
  /** What it had changed, by those steps. */
  changes: SavedRun["changes"];
  plan: PlanStep[];
  approved: boolean;
  back?: SavedRun["back"];
  memory?: Memory;
  unread?: string[];
}

/** A file as somebody wants it; undefined deletes it. */
export interface Wanted {
  path: string;
  content: string | undefined;
  /** If it is not text. */
  bytes?: Buffer;
}

/**
 * A task that stopped goes on, or goes back to one of its steps if `other` says what to do instead. `undecided` are its
 * changes still to be decided in the chat; undefined if the chat no longer has them (VS Code was closed), and then
 * those it had saved are used.
 */
export async function startAgain(saved: SavedRun, undecided: Wanted[] | undefined, other: string | undefined): Promise<Start> {
  const { root, task, steps, changes, plan, approved, selection, guide, active, back, memory, unread } = saved;
  const current = (file: string) => readProject(vscode.Uri.file(toFull(root, file)));
  const read = await Promise.all(saved.files.map(async (name) => ({ path: name, content: await current(name) })));
  const proposed = undecided ?? await Promise.all(changes.map(async (change) => (
    { path: change.path, content: (await mergeWith(await current(change.path), change)).content }
  )));
  const lost = undecided ? [] : saved.documents ?? [];
  const question = goesOn(saved.question, other) + (lost.length ? `\n\n${madeAgain(lost)}` : "");
  return {
    root, task, question, files: read.filter((f): f is SourceFile => f.content !== undefined),
    selection, guide, active, proposed, steps, changes, plan, approved, back, memory, unread,
  };
}

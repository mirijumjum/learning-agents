// Looks at what the developer corrects by hand in the changes they have accepted, when they save the file. A
// correction that repeats is offered as a rule of the project (see core/corrections).
import * as path from "node:path";
import * as vscode from "vscode";
import { Corrected, Lesson, correctionsIn, keepCorrected, lessonIn, lessonKey } from "./core/corrections";
import { t } from "./core/i18n";
import { addProjectNote } from "./core/notes";
import { mayHoldSecrets, samePath } from "./core/workspace";
import { settings } from "./host";

const FOUND_KEY = "devfactory.corrections";
const ANSWERED_KEY = "devfactory.correctionsAnswered";
/** Later than this, a change in the file is another matter. */
const WATCHED_MS = 3600_000;
const MAX_WATCHED = 50;

interface Accepted {
  proposal: string;
  root: string;
  path: string;
  before: string | undefined;
  after: string;
  at: number;
}

export class CorrectionWatch implements vscode.Disposable {
  private accepted: Accepted[] = [];
  private readonly listener: vscode.Disposable;

  constructor(private readonly memory: vscode.Memento, private readonly changed: () => void) {
    this.listener = vscode.workspace.onDidSaveTextDocument((document) => this.saved(document.uri.fsPath, document.getText()));
  }

  dispose(): void {
    this.listener.dispose();
  }

  /** The developer has kept a change: `before` and `after` are the whole file. */
  kept(proposal: string, root: string, relative: string, before: string | undefined, after: string | undefined): void {
    if (after !== undefined && settings().learnCorrections && !mayHoldSecrets(relative)) {
      const others = this.accepted.filter((a) => a.root !== root || !samePath(a.path, relative));
      this.accepted = [...others, { proposal, root, path: relative, before, after, at: Date.now() }].slice(-MAX_WATCHED);
    }
  }

  private saved(full: string, text: string): void {
    const file = this.accepted.find((a) => samePath(path.join(a.root, a.path), full));
    if (!file || Date.now() - file.at > WATCHED_MS || !settings().learnCorrections) {
      return;
    }
    const before = this.lesson;
    void this.memory.update(FOUND_KEY, keepCorrected(this.found, { proposal: file.proposal, path: file.path, found: correctionsIn(file.before, file.after, text) }));
    if (this.lesson?.from !== before?.from || this.lesson?.to !== before?.to) {
      this.changed();
    }
  }

  private get found(): Corrected[] {
    return this.memory.get<Corrected[]>(FOUND_KEY, []);
  }

  /** What to offer now, if there is something. */
  get lesson(): Lesson | undefined {
    return settings().learnCorrections ? lessonIn(this.found, this.memory.get<string[]>(ANSWERED_KEY, [])) : undefined;
  }

  /** Writes it in the notes of the project, or forgets it for good. Returns whether it was written. */
  async answer(yes: boolean, root: string | undefined): Promise<boolean> {
    const { lesson } = this;
    if (!lesson || (yes && !root)) {
      return false;
    }
    if (yes) {
      addProjectNote(root!, t("Write `{0}` instead of `{1}`.", lesson.to, lesson.from));
    }
    await this.memory.update(ANSWERED_KEY, [...this.memory.get<string[]>(ANSWERED_KEY, []), lessonKey(lesson)]);
    return yes;
  }
}

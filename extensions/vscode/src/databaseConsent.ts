// The command that writes the schema may come with the project (.vscode/settings.json): it does not run until the
// developer has seen it and said yes, once for each command and project.
import * as vscode from "vscode";
import { t } from "./core/i18n";

const KEY = "patogramer.schemaAllowed";
let memory: vscode.Memento | undefined;
let asking: Promise<unknown> = Promise.resolve();

export function rememberIn(state: vscode.Memento): void {
  memory = state;
}

const allowedNow = () => memory?.get<string[]>(KEY, []) ?? [];
const keyOf = (root: string, command: string) => `${root}\n${command}`;

/** Without asking: when the developer is not to be interrupted. */
export const isSchemaAllowed = (root: string, command: string): boolean => allowedNow().includes(keyOf(root, command));

export function mayReadSchema(root: string, command: string): Promise<boolean> {
  const answer = asking.then(async () => {
    if (isSchemaAllowed(root, command)) {
      return true;
    }
    const yes = t("Allow");
    const chosen = await vscode.window.showWarningMessage(t("May the model see the tables of the database?"), {
      modal: true, detail: t("Patogramer will run this command of the settings, with your user, and send the model the tables and columns it writes:\n\n{0}", command),
    }, yes);
    if (chosen === yes) {
      await memory?.update(KEY, [...allowedNow(), keyOf(root, command)]);
    }
    return chosen === yes;
  });
  asking = answer.catch(() => undefined);
  return answer;
}

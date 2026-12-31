// The settings were called devfactory.* until version 0.21: what the developer had chosen is copied once to patogramer.*.
import * as vscode from "vscode";

const DONE_KEY = "patogramer.oldSettingsAdopted";

/**
 * Only the settings of the user: those of a repository are not copied to them, because a repository must not decide
 * for every project. The old ones stay where they are, and one already set with its new name wins.
 */
export async function adoptOldSettings(context: vscode.ExtensionContext): Promise<void> {
  if (context.globalState.get<boolean>(DONE_KEY)) {
    return;
  }
  const [old, current] = [vscode.workspace.getConfiguration("devfactory"), vscode.workspace.getConfiguration("patogramer")];
  for (const name of settingNames(context.extension.packageJSON)) {
    const value = old.inspect(name)?.globalValue;
    if (value !== undefined && current.inspect(name)?.globalValue === undefined) {
      try {
        await current.update(name, value, vscode.ConfigurationTarget.Global);
      } catch {
        // settings.json cannot be written: this one keeps its default
      }
    }
  }
  await context.globalState.update(DONE_KEY, true);
}

function settingNames(manifest: { contributes: { configuration: { properties: object } | { properties: object }[] } }): string[] {
  return [manifest.contributes.configuration].flat().flatMap((section) => Object.keys(section.properties)).map((name) => name.slice("patogramer.".length));
}

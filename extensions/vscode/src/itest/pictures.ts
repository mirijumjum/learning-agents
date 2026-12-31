// Pictures of the panel for the manuals, only when they are asked for.
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { PendingChange } from "../core/proposal";
import { waitFor, type Suite } from "./suite";

export async function pictures(suite: Suite): Promise<void> {
  const { inlineChat, folder, inline } = suite;
  // Optional: pictures of the proposal colors in several themes (DEVFACTORY_SHOTS=folder; shots.ps1 takes them).
  const shots = process.env.DEVFACTORY_SHOTS;
  if (shots) {
    const sample = ["class Shapes", "{", "    int Sides = 3;", "    int Old() => 0;", "    // keep", "    int Gone() => 1;", "    int Area() => Sides * 2;", "}", ""].join("\n");
    const proposed = ["// Shapes with any number of sides", "class Shapes", "{", "    int Sides = 4;", "    // keep", "    int Area() => Sides * 2;", "    int Perimeter(int side) => Sides * side;", "}", ""].join("\n");
    fs.writeFileSync(path.join(folder, "src", "Sample.cs"), sample);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const pending = new PendingChange({ path: "src/Sample.cs", action: "modify", content: proposed, diff: "" }, sample);
    await inline.show(folder, pending, { ask: false, focus: true, reveal: true });
    for (const command of ["workbench.action.closeSidebar", "workbench.action.closePanel", "workbench.action.closeAuxiliaryBar", "notifications.clearAll"]) {
      await vscode.commands.executeCommand(command).then(undefined, () => undefined);
    }
    if (process.env.DEVFACTORY_SHOTS_CHAT) {
      const sampleEditor = vscode.window.activeTextEditor!;
      sampleEditor.selection = new vscode.Selection(6, 0, 6, 10);
      const thread = inlineChat.open(sampleEditor)!;
      await vscode.commands.executeCommand("devfactory.inlineChat.ask", { thread, text: "What does Area return?" });
    }
    const themes = process.env.DEVFACTORY_SHOTS_CHAT ? ["Dark Modern", "Light Modern"] : ["Dark Modern", "Light Modern", "Default High Contrast", "Default High Contrast Light", "Monokai", "Solarized Light", "Solarized Dark", "Abyss", "Kimbie Dark", "Quiet Light"];
    for (const [i, theme] of themes.entries()) {
      await vscode.workspace.getConfiguration("workbench").update("colorTheme", theme, vscode.ConfigurationTarget.Global);
      await new Promise((r) => setTimeout(r, 1200));
      fs.writeFileSync(path.join(shots, `ready-${i}.txt`), theme);
      await waitFor(() => fs.existsSync(path.join(shots, `shot-${i}.png`)), `the picture of ${theme}`, 20_000).catch(() => undefined);
    }
    fs.writeFileSync(path.join(shots, "done.txt"), "");
    await vscode.workspace.getConfiguration("workbench").update("colorTheme", undefined, vscode.ConfigurationTarget.Global);
  }
}

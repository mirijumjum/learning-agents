// Runs the integration test (index.ts) in the VS Code installed on this PC, with a throwaway profile and
// workspace: `npm run test:vscode`. VS Code opens a window for a few seconds. Set VSCODE_EXE to choose
// another VS Code. It cannot start while VS Code is installing an update: restart VS Code first.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

function findCode(): string {
  if (process.env.VSCODE_EXE) {
    return process.env.VSCODE_EXE;
  }
  const candidates = process.platform === "win32"
    ? [path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe"), "C:\\Program Files\\Microsoft VS Code\\Code.exe"]
    : process.platform === "darwin"
      ? ["/Applications/Visual Studio Code.app/Contents/MacOS/Electron"]
      : ["/usr/share/code/code", "/usr/bin/code"];
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) {
    throw new Error("VS Code not found: set VSCODE_EXE to its executable.");
  }
  return found;
}

const extension = path.resolve(__dirname, "..", "..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "patogramer-itest-"));
const workspace = path.join(scratch, "ws");
fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
fs.writeFileSync(path.join(workspace, "src", "Calc.cs"), "namespace Demo;\n\npublic static class Calc\n{\n    public static int Add(int a, int b) => a - b;\n}\n");
// As who comes from the version whose settings were called devfactory.*.
fs.mkdirSync(path.join(scratch, "profile", "User"), { recursive: true });
fs.writeFileSync(path.join(scratch, "profile", "User", "settings.json"), JSON.stringify({ "devfactory.agentMaxRounds": 61 }));
const report = path.join(scratch, "result.txt");

const result = spawnSync(findCode(), [
  `--user-data-dir=${path.join(scratch, "profile")}`,
  `--extensions-dir=${path.join(scratch, "extensions")}`,
  "--disable-workspace-trust",
  "--disable-extensions",
  "--skip-welcome",
  "--skip-release-notes",
  "--new-window",
  `--extensionDevelopmentPath=${extension}`,
  `--extensionTestsPath=${path.join(__dirname, "index.js")}`,
  workspace,
], { env: { ...process.env, PATOGRAMER_ITEST_OUT: report }, encoding: "utf8", timeout: 300_000 });

const text = fs.existsSync(report) ? fs.readFileSync(report, "utf8") : "";
console.log(text || (result.stdout + result.stderr).slice(-3000));
fs.rmSync(scratch, { recursive: true, force: true });
process.exit(result.status === 0 && text && !text.includes("FAIL") ? 0 : 1);

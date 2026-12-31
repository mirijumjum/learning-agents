// Integration test inside a real VS Code (run with --extensionTestsPath). Uses demo mode: no server.
// The parts run in this order, in the same window: each one starts from what the ones before it left.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as vscode from "vscode";
import { agentTasks } from "./agentTasks";
import { conversations } from "./conversations";
import { deciding } from "./deciding";
import { files } from "./files";
import { messages } from "./messages";
import { pages } from "./pages";
import { panel } from "./panel";
import { pictures } from "./pictures";
import { preview } from "./preview";
import { proposals } from "./proposals";
import { suggestions } from "./suggestions";
import { openSuite, reportText, step } from "./suite";
import { tools } from "./tools";

const PARTS = [proposals, preview, panel, files, conversations, pages, deciding, agentTasks, messages, suggestions, tools, pictures];

export async function run(): Promise<void> {
  const report = process.env.PATOGRAMER_ITEST_OUT;
  try {
    const suite = await openSuite();
    await step("the settings of when they were called devfactory.* are kept", async () => {
      assert.equal(suite.config().inspect("agentMaxRounds")?.globalValue, 61);
    });
    for (const part of PARTS) {
      await part(suite);
    }
  } finally {
    if (report) {
      fs.writeFileSync(report, reportText());
    }
    for (const setting of ["demoMode", "proposalMode", "checkCommand"]) {
      await vscode.workspace.getConfiguration("patogramer").update(setting, undefined, vscode.ConfigurationTarget.Global);
    }
  }
}

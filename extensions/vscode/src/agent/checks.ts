// Which checks and tests the agent runs for what it changed.
import * as path from "node:path";
import { AgentToolsOptions } from "../core/agentTools";
import { filesIn, joinChecks, partsWith, type ProjectPart } from "../core/check";
import { narrowCheck, relatedTests, testCommand } from "../core/relatedTests";
import { repositoryFiles } from "../core/repository";
import { WorkCopy } from "../core/workCopy";

/** How to check only what changed in a copy: the projects it belongs to and, if the developer wants, only its tests. */
export const checksIn = (copy: WorkCopy, parts: ProjectPart[], related: boolean): Pick<AgentToolsOptions, "checkOf" | "narrow" | "only"> => ({
  checkOf: (changed) => joinChecks(partsWith(parts, changed)),
  only: (files, name) => {
    const checks = (files.length ? partsWith(parts, files) : parts).flatMap((part) => {
      const command = testCommand(part.command, filesIn(files, part), name, testScript(copy.read(path.posix.join(part.folder, "package.json"))));
      return command ? [{ ...part, command }] : [];
    });
    return joinChecks(checks);
  },
  narrow: !related ? undefined : async (changed) => {
    const all = (await repositoryFiles(copy.folder)).map((f) => f.path);
    let narrowed = false;
    const checks = await Promise.all(partsWith(parts, changed).map(async (part) => {
      const within = (file: string) => path.posix.join(part.folder, file);
      const tests = await relatedTests(filesIn(changed, part), filesIn(all, part), (file) => copy.read(within(file)));
      const command = narrowCheck(part.command, tests, testScript(copy.read(within("package.json"))));
      narrowed ||= command !== undefined;
      return { ...part, command: command ?? part.command };
    }));
    return narrowed ? joinChecks(checks) : undefined;
  },
});

/** The "test" of a package.json. */
function testScript(json: string | undefined): string {
  try {
    return String((JSON.parse(json ?? "{}") as { scripts?: { test?: string } }).scripts?.test ?? "");
  } catch {
    return ""; // it is broken: only the whole check can say so
  }
}

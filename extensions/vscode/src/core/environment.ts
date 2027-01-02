import type { Autonomy } from "./permissions";

/** Where the agent works and what is around it, for the model. */
export function environmentText(check: string | undefined, autonomy: Autonomy, inside: string | undefined): string {
  const windows = process.platform === "win32";
  return [
    inside ?? `System: ${windows ? "Windows, commands run in cmd.exe" : `${process.platform}, commands run in /bin/sh`}.`,
    check ? `run_check runs: ${check}` : "No tests or build were found, so there is no run_check: check your work in another way if you can.",
    `${inside ? "" : "Installed dependencies are shared with the project. "}Files that Git ignores are not in the copy.`,
    autonomy === "ask" ? "The developer is asked for permission for each change and command." : "Nobody is watching: decide by yourself, and say in the final answer what you assumed. Risky commands are refused.",
  ].join("\n");
}

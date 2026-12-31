// What the agent asks the developer, and what it tells the model of where it works.
import { PlanReply } from "../core/agentTools";
import { t } from "../core/i18n";
import { Autonomy, PermissionRequest } from "../core/permissions";
import { Prompt, Task } from "../host";

/** Tells the model that the steps it sees are of an earlier time. */
const GOES_ON = "(This task stopped half way and the developer now wants you to go on with it. The steps below are what you had done. They may have changed files since, or kept only part of your changes: read a file again before changing it.)";
/** Tells the model that what it did after the steps it sees is gone. */
const goesBack = (text: string) => `(The developer has gone back to this moment of your work: what you did after the steps below no longer exists. From here they want something else: ${text})`;

/** What is not text is not kept between one time and the next. */
export const madeAgain = (names: string[]) => `(These files that you had made or changed are not text and are now as they were before your work: ${names.join(", ")}. If they are still needed, make them again.)`;

/** The question of a task that goes on, with what the model has to know of that. `other` is what is wanted instead. */
export const goesOn = (question: string, other: string | undefined) => `${question.replace(GOES_ON, "").trimEnd()}\n\n${other === undefined ? GOES_ON : goesBack(other)}`;

/** Asks for permission for one thing, and offers to allow it for longer if it can be. */
export function permissionPrompt(request: PermissionRequest, always: boolean, risk: string | undefined): Prompt {
  const lasting = request.kind === "edit" ? t("Allow all changes in this task") : request.kind === "page" ? t("Always this site, in this project") : t("Always in this project");
  return {
    kind: "permission", title: request.title, reason: request.reason, detail: request.detail, diff: request.kind === "edit",
    warning: request.kind === "external" ? t("This tool belongs to another program: it gets what is shown here, and may act outside this project.") : risk ? riskText(request) : undefined,
    options: [{ value: "once", label: t("Allow") }, ...(always ? [{ value: "always", label: lasting }] : []), { value: "no", label: t("No") }],
    input: true,
  };
}

function riskText({ kind }: PermissionRequest): string {
  return kind === "page"
    ? t("This address is inside your computer or your network, and what it says goes to the model.")
    : t("Look at it twice: it could affect things outside this project.");
}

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

/** The plan before anything is changed: the developer can correct it, or ask for another. */
export async function approvePlan(task: Task, steps: string[], notes: string | undefined): Promise<PlanReply> {
  const { value, text } = await task.prompt({
    kind: "plan", title: t("This is my plan. Is it all right?"), reason: notes, steps,
    options: [{ value: "ok", label: t("Go ahead") }, { value: "other", label: t("Another plan") }], input: true,
  });
  const wanted = text.split("\n").map((line) => line.replace(/^\s*(\d+[.)]|[-*])\s+/, "").trim()).filter(Boolean);
  return value === "ok" ? { approved: true, steps: wanted.length ? wanted : steps } : { approved: false, comment: text };
}

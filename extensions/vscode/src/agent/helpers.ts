// Others that work for the agent: those that look for answers, those that write a part, and the one that reviews.
import { describeCall } from "../core/describeCall";
import { runAgent } from "../core/agentLoop";
import { AgentTools } from "../core/agentTools";
import { t } from "../core/i18n";
import { unifiedDiff } from "../core/lineDiff";
import type { Finding } from "../core/models";
import { partsOf, shareWork } from "../core/sharedWork";
import { askWithTools } from "../core/toolLoop";
import { Toolbox, ToolError } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";
import { describe, settings } from "../host";
import { projectTools } from "../projectTools";
import { checksIn } from "./checks";
import { copyToolbox } from "./editorTools";
import type { Job } from "./job";

const MAX_HELPERS = 4;
const HELPERS_AT_ONCE = 2;
/** More than this is not read well by a reviewer, and may not fit in the model. The same in Visual Studio. */
const MAX_REVIEW_CHARS = 200_000;

/** The tools of a helper that writes. */
const HELPER_TOOLS = ["list_files", "search_code", "read_file", "git_history", "git_changes", "edit_file", "write_file", "delete_file", "run_check", "file_outline", "run_tests"];

/** Several questions about the code at once, each with its own conversation that only reads. */
export async function askHelpers(args: Record<string, unknown>, { client, info, root, project, model, did, spent, task: { signal } }: Job): Promise<string> {
  const questions = (Array.isArray(args.questions) ? args.questions : []).map(String).filter((q) => q.trim()).slice(0, MAX_HELPERS);
  if (!questions.length) {
    throw new ToolError('"questions" is missing.');
  }
  const answers: string[] = [];
  let next = 0;
  const helper = async () => {
    for (let i = next++; i < questions.length; i = next++) {
      const tools = projectTools(root, Math.floor((info.tool_chars ?? 60_000) / 2), [], (call) => did(`${t("Helper {0}", i + 1)}: ${describeCall(call)}`));
      try {
        const { reply, tokens } = await askWithTools((use) => client.askStream({ question: questions[i], files: [], activity: "helper", model: model("search"), project, ...use }, () => undefined, signal), tools, signal);
        spent(tokens);
        answers[i] = reply.answer;
      } catch (error) {
        signal.throwIfAborted();
        answers[i] = `Error: ${describe(error)}`;
      }
    }
  };
  await Promise.all(Array.from({ length: HELPERS_AT_ONCE }, helper));
  return questions.map((question, i) => `## ${question}\n\n${answers[i]}`).join("\n\n");
}

/** Several parts of the changes at once, each done by a helper in a copy of its own. */
export async function shareAmongHelpers(tools: AgentTools, box: Toolbox, copy: WorkCopy, args: Record<string, unknown>, job: Job, limits: { maxRounds: number; maxTokens: number }): Promise<string> {
  const parts = partsOf(args);
  if (tools.planning) {
    throw new ToolError("Not yet: the developer has to approve your plan first.");
  }
  const { client, info, root, project, guide, check, parts: projects, container, environment, permissions, did, spent, used, task: { signal } } = job;
  try {
    return await shareWork(copy, parts, async (part, own) => {
      const mine = copyToolbox(root, own);
      const acting = new AgentTools(own, mine, permissions, { check, ...checksIn(own, projects, settings().agentRelatedTests), changed: false, container, onPlan: () => undefined, onOutput: () => undefined });
      const request = { question: part.task, files: [], guide, project, environment, external: [], activity: "helper", model: job.model(part.simple ? "simple" : "work") };
      try {
        const { text, stopped } = await runAgent({
          send: (use) => client.agentStream({ ...request, ...use }, () => undefined, signal),
          run: (call, limit) => {
            did(`${part.title}: ${describeCall(call)}`);
            return mine.run(call, limit, signal);
          },
          verify: async () => undefined, // the whole is checked, once it is together
          names: HELPER_TOOLS.filter((name) => name in mine.tools), limit: Math.floor((info.tool_chars ?? 60_000) / 2),
          ...limits, signal, onStep: async () => undefined, onTokens: spent, used,
        });
        return stopped ? `${text}\n(It stopped before finishing: it reached the limit of ${stopped}.)` : text;
      } finally {
        acting.dispose();
      }
    }, signal);
  } finally {
    tools.touched = true;
    box.forget();
  }
}

/** Another look at what it changed, by a model that has not seen the work. Undefined: there was nothing to look at, or it could not. */
export async function reviewChanges(copy: WorkCopy, request: string, { client, project, model, did, spent, task: { signal } }: Job): Promise<Finding[] | undefined> {
  const diff = (await copy.changes()).changes.map((c) => unifiedDiff(c.path, c.before, c.after)).join("");
  if (!diff) {
    return undefined;
  }
  did(t("Reviewing its own changes"));
  try {
    if (diff.length > MAX_REVIEW_CHARS) {
      throw new Error(t("there are too many"));
    }
    const { findings, tokens } = await client.review({ diff, request: request.slice(0, 10_000), files: [], project, activity: "helper", model: model("review") }, signal);
    spent(tokens);
    return findings.filter((f) => f.severity !== "info");
  } catch (error) {
    signal.throwIfAborted();
    did(t("It could not review its changes: {0}", describe(error)));
    return undefined;
  }
}

// One task of the agent, from the copy of the project to what it leaves.
import { Finished } from "../core/agentLoop";
import { AgentTools, AgentToolsOptions } from "../core/agentTools";
import { findChecks, joinChecks } from "../core/check";
import { checkContainer, containerText } from "../core/container";
import { t } from "../core/i18n";
import { externalTools, McpServer } from "../core/mcp";
import { modelFor } from "../core/modelParts";
import type { ServerInfo } from "../core/models";
import { Autonomy, Permissions } from "../core/permissions";
import type { FileStore, SavedRun } from "../core/savedRuns";
import { CancelledError, PatolinkApi } from "../core/serverClient";
import { WorkCopy } from "../core/workCopy";
import { projectName } from "../core/workspace";
import { Host, settings, Task } from "../host";
import { unsavedFiles } from "../projectTools";
import { checksIn } from "./checks";
import { addEditorTools, copyToolbox } from "./editorTools";
import { addExternalTools, connectServers } from "./externalTools";
import { shareAmongHelpers } from "./helpers";
import type { Job } from "./job";
import { Progress } from "./progress";
import { approvePlan, environmentText } from "./prompts";
import { type AgentResult, collect } from "./result";
import type { Start } from "./start";
import { AgentSteps } from "./steps";

const WINDOWS = process.platform === "win32";

/** What a task needs of the agent of the project. */
interface RunHost {
  host: Host;
  /** What each run was doing, to go on if it stops. */
  runs: FileStore<SavedRun>;
  /** Those that finished, to go back to one of their steps. */
  finished: FileStore<SavedRun>;
  permissions(autonomy: Autonomy, task: Task): Permissions;
  /** The copy of the project is made: the developer's files are free again. */
  copied(): void;
  /** A whole task ended: it says what the next ones may take. */
  took(tokens: number, seconds: number): void;
}

export class AgentRun {
  private readonly options = settings();
  private readonly began = Date.now();
  private readonly progress: Progress;
  private copy: WorkCopy | undefined;
  private tools: AgentTools | undefined;
  private servers: McpServer[] = [];

  constructor(private readonly agent: RunHost, private readonly client: PatolinkApi, private readonly info: ServerInfo, private readonly task: Task, private readonly start: Start) {
    this.progress = new Progress(agent.host, task, agent.runs, start);
  }

  tell(text: string): void {
    this.progress.tell(text);
  }

  async run(): Promise<AgentResult> {
    try {
      const copy = await this.copyProject();
      const steps = await this.prepare(copy);
      return await this.finish(copy, steps, await steps.run());
    } catch (error) {
      return await this.leave(error);
    } finally {
      this.close();
    }
  }

  private async copyProject(): Promise<WorkCopy> {
    const { start: { root, proposed }, task: { signal }, options: { agentContainer: container } } = this;
    if (container) {
      await checkContainer(container, signal);
    }
    const linked = !(container && WINDOWS); // the dependencies of Windows are of no use in Linux
    this.copy = await WorkCopy.create(root, unsavedFiles(root), proposed, signal, undefined, linked);
    this.agent.copied();
    return this.copy;
  }

  /** Its tools over the copy, and what every part of the work has to know. */
  private async prepare(copy: WorkCopy): Promise<AgentSteps> {
    const { start, options, progress } = this;
    const job = await this.describeJob(copy);
    this.servers = await connectServers(this.info.mcp_allowed ?? ["*"], progress.did, this.task.signal);
    const external = externalTools(this.servers);
    const box = copyToolbox(start.root, copy);
    const tools = this.tools = new AgentTools(copy, box, job.permissions, this.toolOptions(copy, job));
    addEditorTools(box, tools, copy, job);
    if (options.agentHelpers) {
      box.tools.share_work = (args) => shareAmongHelpers(tools, box, copy, args, job, { maxRounds: options.agentMaxRounds, maxTokens: options.agentMaxTokens });
    }
    addExternalTools(box, tools, external, this.task.signal);
    return new AgentSteps(job, start, options, progress, copy, box, tools, external);
  }

  private async describeJob(copy: WorkCopy): Promise<Job> {
    const { client, info, task, start: { root, guide }, progress, options } = this;
    const { agentPermissions: autonomy, checkCommand, agentContainer: container, agentMixModels, agentModel } = options;
    const parts = checkCommand ? [{ folder: "", command: checkCommand }] : findChecks(copy.folder, WINDOWS && !container);
    const check = joinChecks(parts);
    const chooses = info.features?.includes("model_choice");
    return {
      client, info, root, project: await projectName(root), guide, check, parts, container, task,
      environment: environmentText(check, autonomy, container && containerText(container, copy.folder, WINDOWS, copy.linked.length > 0)),
      permissions: this.agent.permissions(autonomy, task),
      model: (part) => (!chooses ? undefined : agentMixModels ? modelFor(part, agentModel) : agentModel),
      did: progress.did, spent: progress.spent, used: () => progress.tokens,
    };
  }

  private toolOptions(copy: WorkCopy, { check, parts, container, permissions: { autonomy } }: Job): AgentToolsOptions {
    const { info, start, options, progress, task } = this;
    const asksPlan = options.agentPlan && autonomy === "ask" && !start.approved && info.features?.includes("agent_plan");
    return {
      check, ...checksIn(copy, parts, options.agentRelatedTests), proves: options.agentTestFirst, changed: start.proposed.length > 0, container,
      screenshots: info.features?.includes("screenshots"),
      onPlan: (plan) => progress.setPlan(plan),
      onOutput: (command, output) => progress.show({ live: output === undefined ? undefined : { command, output } }),
      ...(asksPlan && {
        approvePlan: async (steps, notes) => {
          const reply = await approvePlan(task, steps, notes);
          progress.state.approved = reply.approved;
          return reply;
        },
      }),
    };
  }

  private async finish(copy: WorkCopy, steps: AgentSteps, done: Finished): Promise<AgentResult> {
    const { progress, start } = this;
    const sound = await steps.isSound() && !done.stopped;
    const result = await collect(start.root, copy, { summary: "", sound, tokens: progress.tokens, failure: undefined }, steps.tried);
    if (!done.stopped) {
      progress.finish(this.agent.finished);
    }
    progress.end({ text: endText(done), report: result.report });
    if (!done.stopped && !start.steps.length && progress.tokens) { // one that went on did only a part here
      this.agent.took(progress.tokens, (Date.now() - this.began) / 1000);
    }
    return result;
  }

  /** It could not finish. What it had done is not lost: the developer decides. */
  private async leave(error: unknown): Promise<AgentResult> {
    const { progress, start, copy } = this;
    progress.end({ text: progress.text });
    const failure = this.task.signal.aborted ? new CancelledError() : error;
    const base = { summary: t("Not finished: this is what was done so far."), sound: false, tokens: progress.tokens, failure };
    const left = copy && (await collect(start.root, copy, base).catch(() => undefined));
    if (!left?.files.length && !left?.changes.length && !left?.documents.length) {
      throw failure;
    }
    return left;
  }

  private close(): void {
    this.tools?.dispose();
    this.servers.forEach((server) => server.close());
    this.copy?.dispose();
    this.task.say(this.agent.host.isDemo ? "" : t("{0} tokens.", this.progress.tokens));
  }
}

/** What the developer should know about the check, whatever the model says. */
function endText({ text, stopped }: Finished): string {
  const why = stopped === "rounds"
    ? t("Stopped: it reached the most steps a task may take (setting patogramer.agentMaxRounds).")
    : stopped ? t("Stopped: it reached the most tokens a task may use (setting patogramer.agentMaxTokens).") : "";
  return [text, why].filter(Boolean).join("\n\n");
}

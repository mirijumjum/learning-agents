// The work of the agent once it has its copy and its tools: what happens at each step, and before it is over.
import { Finished, Memory, type Outcome, runAgent } from "../core/agentLoop";
import { AgentTools } from "../core/agentTools";
import { selfReviewText } from "../core/context";
import { t } from "../core/i18n";
import { ExternalTool, externalTools } from "../core/mcp";
import type { AskResponse, ToolCall, ToolStep, ToolUse } from "../core/models";
import { Work } from "../core/report";
import { Toolbox, type ToolResult } from "../core/toolbox";
import { WorkCopy } from "../core/workCopy";
import { settings } from "../host";
import { describeCall } from "../projectTools";
import { reviewChanges } from "./helpers";
import type { Job } from "./job";
import { Progress } from "./progress";
import type { Start } from "./start";

const CHECK_CHARS = 12_000;

export class AgentSteps {
  /** What came of the review of its own changes. */
  reviewed: Work["review"];

  constructor(
    private readonly job: Job,
    private readonly start: Start,
    private readonly options: ReturnType<typeof settings>,
    private readonly progress: Progress,
    private readonly copy: WorkCopy,
    private readonly box: Toolbox,
    private readonly tools: AgentTools,
    private readonly external: ReturnType<typeof externalTools>,
  ) {}

  run(): Promise<Finished> {
    const { job, start, options, progress, external } = this;
    const { client, info, project, task: { signal } } = job;
    return runAgent({
      send: this.sender(),
      run: (call, limit) => this.call(call, limit),
      verify: async () => (await this.check()) ?? this.prove(),
      news: () => progress.news(),
      ...(info.features?.includes("agent_summary") && {
        summarize: (steps) => {
          progress.did(t("Summing up what it has done, to make room"));
          return client.summarize({ question: start.question, steps, project }, signal);
        },
      }),
      review: () => this.review(),
      names: Object.keys(this.box.tools).filter((name) => !external.has(name)),
      limit: info.tool_chars ?? 60_000, maxRounds: options.agentMaxRounds, maxTokens: options.agentMaxTokens, signal,
      steps: start.steps, memory: start.memory, used: job.used,
      onStep: (steps, memory) => this.saveStep(steps, memory),
      onTokens: progress.spent,
    });
  }

  /** Whether what it leaves works, as far as its check and its proof can say. */
  async isSound(): Promise<boolean> {
    return this.tools.checked?.result.exitCode === 0 && !(await this.tools.needsCheck()) && this.tools.proof?.proven !== false;
  }

  /** What it did to know that its changes are right. */
  get tried(): Pick<Work, "check" | "proof" | "review"> {
    const { checked, checkRefused, proof } = this.tools;
    return {
      check: { command: checked?.result.command ?? this.job.check, exitCode: checked?.result.exitCode, refused: Boolean(checkRefused) },
      proof, review: this.reviewed,
    };
  }

  /** How each step is asked for: the request does not change, only what the loop adds. */
  private sender(): (use: ToolUse) => Promise<AskResponse> {
    const { job, start, progress } = this;
    const request = {
      question: start.question, files: start.files, selection: start.selection, guide: start.guide, project: job.project,
      environment: job.environment, external: [...this.external.values()].map((e): ExternalTool => e.described),
    };
    return (use) => {
      progress.write("");
      return job.client.agentStream(
        { ...request, model: job.model(this.tools.planning ? "plan" : "work"), ...use },
        (piece) => progress.write(progress.text + piece), job.task.signal,
      );
    };
  }

  private call(call: ToolCall, limit: number): Promise<ToolResult> {
    if (call.name !== "update_plan" && call.name !== "propose_plan") {
      this.progress.did(this.external.has(call.name) ? t("Used {0}", call.name.replace("__", " · ")) : describeCall(call));
    }
    return this.box.run(call, limit, this.job.task.signal);
  }

  /** Runs the check if something changed since the last one. Undefined: it passes, or the developer does not want it to run. */
  private async check(): Promise<Outcome | undefined> {
    const { tools } = this;
    if (!(await tools.needsCheck())) {
      return undefined;
    }
    const call: ToolCall = { id: `check-${this.progress.count}`, name: "run_check", arguments: {} };
    tools.finishing = true;
    const { text } = await this.call(call, CHECK_CHARS).finally(() => (tools.finishing = false));
    return tools.checked?.result.exitCode === 0 || tools.checkRefused ? undefined : { call, text };
  }

  /** Tries again the test of a fix if something changed since. Undefined: it still proves it. */
  private async prove(): Promise<Outcome | undefined> {
    const { tools, progress } = this;
    if (!(await tools.needsProof())) {
      return undefined;
    }
    progress.did(t("Trying again the test of the fix"));
    const text = await tools.proveAgain(CHECK_CHARS, this.job.task.signal);
    const { tests, command, proven } = tools.proof!;
    return proven ? undefined : { call: { id: `proof-${progress.count}`, name: "prove_fix", arguments: { tests, command } }, text };
  }

  /** Looks once at its own changes. Undefined: there is nothing to correct. */
  private async review(): Promise<Outcome | undefined> {
    const { progress } = this;
    if (!this.options.agentReview || progress.state.reviewed) {
      return undefined;
    }
    const findings = await reviewChanges(this.copy, this.start.task, this.job);
    progress.state.reviewed = true;
    this.reviewed = findings?.length ?? "failed";
    return findings?.length ? { call: { id: `review-${progress.count}`, name: "review_changes", arguments: {} }, text: selfReviewText(findings) } : undefined;
  }

  private async saveStep(steps: readonly ToolStep[], memory: Memory | undefined): Promise<void> {
    const { start, progress, tools } = this;
    progress.state.steps = [...steps];
    progress.state.memory = memory;
    if (tools.touched || (start.proposed.length && !progress.state.changes.length)) {
      tools.touched = false;
      const { changes, documents } = await this.copy.changes();
      progress.state.documents = documents.map((d) => d.path);
      progress.stepDone(steps.length, start.plan, changes);
    }
    progress.save();
  }
}

// What the panel draws, taken from every part. Only data: no tokens.
import type { Controller } from "./controller";
import { duration } from "./core/duration";
import { levelOf } from "./core/effort";
import { Thread } from "./core/history";
import { getLanguage } from "./core/i18n";
import { AGENT_MODES, MODES, modeText, QUICK_MODES, settings } from "./host";

/** Everything that is on screen. */
export class PanelState {
  constructor(private readonly controller: Controller) {}

  view() {
    const now = settings();
    const { agentPermissions, agentPlan, agentReview, agentTestFirst, agentHelpers, agentMixModels, agentModel, agentMaxTokens, completions, model, firstSteps, proposalMode: decides } = now;
    const features = this.controller.connection.info?.features ?? [];
    const { current, chats } = this.controller.history;
    return {
      language: getLanguage(),
      modes: MODES.map(({ id, optional }) => ({ id, label: modeText(id).label, placeholder: modeText(id).placeholder, optional: Boolean(optional), quick: QUICK_MODES.includes(id), agent: AGENT_MODES.includes(id) })),
      tab: current.agent ? "agent" : "chat",
      /** The Agent tab with no task open: its list. */
      listing: Boolean(current.agent) && !current.entries.length,
      agentTasks: this.agentTasks(),
      mode: this.controller.tabs.mode,
      proposalMode: decides,
      agentPermissions,
      agentPlan: { available: features.includes("agent_plan"), on: agentPlan },
      agentReview,
      agentTestFirst,
      agentHelpers,
      agentMixModels,
      agentModel,
      agentLevel: levelOf(now, [...(this.controller.connection.choosesModel ? [] : ["agentModel", "agentMixModels"] as const), ...(agentPermissions === "auto" || !features.includes("agent_plan") ? ["agentPlan"] as const : [])]),
      agentEstimate: this.estimateView(),
      lesson: this.controller.corrections.lesson,
      moment: this.controller.halfWay.moment,
      typing: this.controller.typing.view(),
      listens: this.controller.agent.listens(current.id),
      agentMaxTokens,
      completions: { available: features.includes("complete"), on: completions },
      model: { available: this.controller.connection.choosesModel, chosen: model, names: this.controller.connection.who?.models ?? {} },
      rates: features.includes("feedback"),
      update: this.controller.newVersion(),
      firstSteps: firstSteps ? this.controller.firstSteps.view(this.controller.connection.ready) : undefined,
      connection: this.controller.connection.view(),
      ...this.controller.tasks.view(),
      ...this.controller.context.view(),
      ...this.controller.pages.view(),
      thread: { title: current.title, count: chats.length, tokens: current.tokens ?? 0 },
      focus: this.controller.conversations.takeFocus(),
      check: this.controller.check.command() ?? "",
      guide: this.controller.guide.view(),
      explore: { available: this.controller.connection.streams && features.includes("tools"), on: this.controller.explore },
      history: this.historyView(),
      resume: this.controller.messenger.stoppedRun() !== undefined,
      waiting: current.waiting && { id: current.id, paused: this.controller.queue.isPaused(current.id) },
      proposal: this.controller.proposals.view(),
    };
  }

  /** What a task usually takes here, for the Agent tab. */
  estimateView() {
    const usual = this.controller.agent.estimate();
    const [from, to] = usual?.seconds.map(duration) ?? [];
    return usual && { tasks: usual.tasks, tokens: usual.tokens, time: from === to ? from : `${from} – ${to}` };
  }

  /** The tasks of the agent, those that need the developer first, and what each one is at. */
  agentTasks(): unknown[] {
    const order = { asking: 0, decide: 1, working: 2, waiting: 3, stopped: 4, failed: 5, finished: 6 };
    const queue = this.controller.queue.waiting.map((t) => t.id);
    return this.controller.history.agentTasks.map((thread) => ({
      id: thread.id, title: thread.title, updated: thread.updated, tokens: thread.tokens ?? 0,
      ...this.taskState(thread),
      ...(thread.waiting && { place: queue.indexOf(thread.id) + 1, paused: this.controller.queue.isPaused(thread.id) }),
    })).sort((a, b) => order[a.state] - order[b.state]);
  }

  taskState(thread: Thread): { state: "asking" | "decide" | "working" | "waiting" | "stopped" | "failed" | "finished"; label?: string; [more: string]: unknown } {
    const doing = this.controller.tasks.doing(thread.id);
    const agent = thread.entries.filter((e) => e.role === "assistant" && e.kind === "agent").at(-1);
    if (doing) {
      const { label, started, asking } = doing;
      const own = agent?.role === "assistant" && agent.kind === "agent" && agent.streaming ? agent : undefined;
      return {
        state: asking ? "asking" : "working", label, started, prompt: asking,
        steps: own?.plan.length, done: own?.plan.filter((step) => step.status === "done").length, doing: own?.live?.command ?? own?.looked.at(-1),
      };
    }
    if (thread.waiting) {
      return { state: "waiting" };
    }
    if (this.controller.proposals.of(thread.id)?.conversation.changes.some((c) => c.status === "pending")) {
      return { state: "decide" };
    }
    const last = thread.entries.filter((e) => e.role === "assistant").at(-1);
    return { state: agent && this.controller.agent.canResume(agent.id) ? "stopped" : last?.kind === "error" || last?.kind === "note" && !agent ? "failed" : "finished" };
  }

  historyView(): unknown[] {
    const failed = this.controller.messenger.failedMessage() !== undefined && this.controller.history.all.at(-1)?.id;
    const again = (id: string) => (!this.controller.isBusy && this.controller.messenger.askedFor(id) ? { again: true } : {});
    return this.controller.history.all.map((entry) => {
      if (entry.role === "assistant" && "rating" in entry && entry.rating === false) {
        entry = { ...entry, ...again(entry.id) };
      }
      if (entry.role === "user") {
        return entry.files.length ? { ...entry, links: this.controller.links.of(entry) } : entry;
      }
      switch (entry.kind) {
        case "proposal":
          return { ...entry, ...this.controller.proposals.entryView(entry), links: this.controller.links.of(entry) };
        case "answer":
          return entry.streaming ? entry : { ...entry, doable: this.controller.messenger.questionOf(entry.id) !== undefined, links: this.controller.links.of(entry) };
        case "agent":
          return entry.streaming ? entry : { ...entry, links: this.controller.links.of(entry), points: this.controller.agent.canGoBack(entry.id) ? entry.points : [] };
        case "review":
          return { ...entry, links: this.controller.links.of(entry) };
        default:
          return entry.id === failed ? { ...entry, retry: true } : entry;
      }
    });
  }
}

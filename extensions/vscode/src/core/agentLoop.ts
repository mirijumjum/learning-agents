// The agent's work: the model asks for something, it is done, it sees the result, and so on until it says it has
// finished; then the project is checked, and if that fails it goes on. The server keeps nothing between requests.
import type { AskResponse, ToolCall, ToolStep, ToolUse } from "./models";
import type { ToolResult } from "./toolbox";

const LEFT_OUT = "(left out to save space: ask for it again if you need it)";
/** Arguments longer than this (the content of a file) are left out of old steps too. */
const LONG_ARGUMENT = 400;
const MIN_ROOM = 1500;
const SAME_AGAIN = 3;
/** A server takes no more steps than these. */
const MAX_STEPS = 100;
/** Of the limit, what the latest steps may take when the others are summed up. */
const KEPT = 0.3;

/** What stands for the first steps of a task when they no longer fit: they are kept, but the model gets this. */
export interface Memory {
  text: string;
  /** How many steps it covers. */
  covers: number;
}

/** What came of something that the model did not ask for, for it to go on from. */
export interface Outcome {
  call: ToolCall;
  text: string;
}

export interface Work {
  send(use: ToolUse): Promise<AskResponse>;
  run(call: ToolCall, limit: number, signal: AbortSignal): Promise<ToolResult>;
  /** Tries what was done, if it is needed: the check that ran and its result, for the model to go on from. */
  verify(): Promise<Outcome | undefined>;
  /** Reviews what was done, once it works: what it found, for the model to fix. Undefined: nothing, or it is not wanted. */
  review?(): Promise<Outcome | undefined>;
  /** What the developer has said since the last time, if they have. */
  news?(): string | undefined;
  /** Sums up steps that no longer fit. Undefined, or an error: they are cut down instead. */
  summarize?(steps: ToolStep[]): Promise<{ text: string; tokens: number }>;
  names: string[];
  /** Characters the steps may add up to. The oldest are summed up to stay below. */
  limit: number;
  maxRounds: number;
  maxTokens: number;
  signal: AbortSignal;
  /** The steps of an earlier time, to go on from them. */
  steps?: ToolStep[];
  memory?: Memory;
  /** Told after each step, with all of them. */
  onStep(steps: readonly ToolStep[], memory: Memory | undefined): Promise<void>;
  /** What each request used. */
  onTokens(tokens: number): void;
  /** What the whole task has used, if others work for it too. */
  used?(): number;
}

export interface Finished {
  text: string;
  tokens: number;
  /** It had to stop before it said it had finished. */
  stopped?: "rounds" | "tokens";
}

const sizeOf = (step: ToolStep) => step.results.reduce((sum, r) => sum + r.text.length, step.text.length + JSON.stringify(step.calls.map((c) => c.arguments)).length);

/**
 * Cuts down the oldest steps when they no longer fit, well below the limit, so it is seldom: every change makes a
 * model server read the whole conversation again. The latest step always stays.
 */
export function makeRoom(steps: ToolStep[], limit: number): void {
  let total = steps.reduce((sum, step) => sum + sizeOf(step), 0);
  if (total <= limit) {
    return;
  }
  for (const step of steps.slice(0, -1)) {
    if (total <= limit * 0.6) {
      return;
    }
    const before = sizeOf(step);
    step.results = step.results.map((r) => (r.text.length > LEFT_OUT.length ? { ...r, text: LEFT_OUT } : r));
    step.calls = step.calls.map((call) => ({
      ...call,
      arguments: Object.fromEntries(Object.entries(call.arguments).map(([name, value]) => [name, typeof value === "string" && value.length > LONG_ARGUMENT ? LEFT_OUT : value])),
    }));
    total += sizeOf(step) - before;
  }
}

/** A step that the model did not ask for: something it has to know. Its instructions say what each name is. */
const told = (id: string, name: string, text: string, said = ""): ToolStep => ({ text: said, calls: [{ id, name, arguments: {} }], results: [{ id, text }] });

/** The steps as the model gets them. */
export function remembered(steps: ToolStep[], memory: Memory | undefined): ToolStep[] {
  return memory ? [told("summary", "summary_of_your_work", memory.text), ...steps.slice(memory.covers)] : steps;
}

/** The same, with the oldest steps cut down if they do not fit. The summary stays whole: it is all that is left of the others. */
function fitted(steps: ToolStep[], memory: Memory | undefined, limit: number): ToolStep[] {
  const latest = steps.slice(memory?.covers ?? 0);
  makeRoom(latest, limit - (memory?.text.length ?? 0));
  return remembered([...steps.slice(0, memory?.covers ?? 0), ...latest.slice(1 - MAX_STEPS)], memory);
}

/** How many of the first steps to sum up so that the rest fits well. The latest one always stays. */
function tooMany(steps: ToolStep[], memory: Memory | undefined, limit: number): number {
  const seen = remembered(steps, memory);
  if (seen.length <= MAX_STEPS && seen.reduce((sum, step) => sum + sizeOf(step), 0) <= limit) {
    return 0;
  }
  let first = steps.length - 1;
  let size = sizeOf(steps[first]);
  while (first > 0 && steps.length - first < MAX_STEPS / 2 && size + sizeOf(steps[first - 1]) <= limit * KEPT) {
    size += sizeOf(steps[--first]);
  }
  return first > (memory?.covers ?? 0) ? first : 0;
}

export async function runAgent(work: Work): Promise<Finished> {
  return new AgentLoop(work).run();
}

class AgentLoop {
  private readonly steps: ToolStep[];
  /** How many times each call has had the same result. */
  private readonly repeated = new Map<string, number>();
  private memory?: Memory;
  private canSummarize: boolean;
  private tokens = 0;
  private messages = 0;

  constructor(private readonly work: Work) {
    this.steps = [...(work.steps ?? [])];
    this.memory = work.memory;
    this.canSummarize = Boolean(work.summarize);
  }

  async run(): Promise<Finished> {
    const { work } = this;
    for (let round = 1; ; round++) {
      const stopped = (work.used?.() ?? this.tokens) >= work.maxTokens ? "tokens" : round > work.maxRounds ? "rounds" : undefined;
      await this.listen();
      const reply = await work.send({ tools: work.names, steps: await this.fit(), last: Boolean(stopped) });
      work.signal.throwIfAborted();
      this.spend(reply.tokens);
      if (stopped) {
        return { text: reply.answer, tokens: this.tokens, stopped };
      }
      if (reply.calls?.length) {
        await this.add({ text: reply.answer, calls: reply.calls, results: await this.runCalls(reply.calls) });
      } else if (await this.isFinished(reply.answer)) {
        return { text: reply.answer, tokens: this.tokens };
      }
    }
  }

  private spend(more: number): void {
    this.tokens += more;
    this.work.onTokens(more);
  }

  private async add(step: ToolStep): Promise<void> {
    this.steps.push(step);
    await this.work.onStep(this.steps, this.memory);
  }

  /** Adds what the developer has said, if they have. `answer` is what the model was saying. */
  private async listen(answer?: string): Promise<boolean> {
    const said = this.work.news?.();
    if (said) {
      await this.add(told(`developer-${this.steps.length}-${++this.messages}`, "developer_says", said, answer));
    }
    return Boolean(said);
  }

  /** The steps for the next request: the first ones are summed up if there is no room for all. */
  private async fit(): Promise<ToolStep[]> {
    const { limit, signal } = this.work;
    const covers = this.canSummarize ? tooMany(this.steps, this.memory, limit) : 0;
    if (covers) {
      const old = fitted(structuredClone(this.steps.slice(0, covers)), this.memory, limit);
      try {
        const { text, tokens } = await this.work.summarize!(old);
        this.spend(tokens);
        this.memory = { text, covers };
      } catch {
        signal.throwIfAborted();
        this.canSummarize = false; // it can go on without
      }
    }
    return fitted(this.steps, this.memory, limit);
  }

  /** The model says it has finished: it has, unless the developer said something else or what it did does not work. */
  private async isFinished(answer: string): Promise<boolean> {
    if (await this.listen(answer)) {
      return false;
    }
    const wrong = (await this.work.verify()) ?? (await this.work.review?.());
    this.work.signal.throwIfAborted();
    if (!wrong) {
      return !(await this.listen(answer));
    }
    await this.add({ text: answer, calls: [wrong.call], results: [{ id: wrong.call.id, text: wrong.text }] });
    return false;
  }

  /** One at a time: a change comes before the check that follows it. */
  private async runCalls(calls: ToolCall[]): Promise<ToolStep["results"]> {
    const { work } = this;
    const room = Math.max(MIN_ROOM, Math.floor((work.limit * 0.4) / calls.length));
    const results: ToolStep["results"] = [];
    for (const call of calls) {
      const { text, image } = await work.run(call, room, work.signal);
      work.signal.throwIfAborted();
      if (image) { // only the latest is of use, and each one is large
        [...this.steps.map((step) => step.results), results].flat().forEach((result) => delete result.image);
      }
      results.push({ id: call.id, ...(image && { image }), text: this.withWarning(call, text) });
    }
    return results;
  }

  private withWarning(call: ToolCall, text: string): string {
    const key = JSON.stringify([call.name, call.arguments, text]);
    const times = (this.repeated.get(key) ?? 0) + 1;
    this.repeated.set(key, times);
    return times < SAME_AGAIN ? text : `${text}\n(You have done exactly this ${times} times with the same result: try something else, or finish and explain.)`;
  }
}

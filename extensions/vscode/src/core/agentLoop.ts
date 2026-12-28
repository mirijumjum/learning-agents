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

export interface Work {
  send(use: ToolUse): Promise<AskResponse>;
  run(call: ToolCall, limit: number, signal: AbortSignal): Promise<ToolResult>;
  /** Tries what was done, if it is needed: the check that ran and its result, for the model to go on from. */
  verify(): Promise<{ call: ToolCall; text: string } | undefined>;
  /** Reviews what was done, once it works: what it found, for the model to fix. Undefined: nothing, or it is not wanted. */
  review?(): Promise<{ call: ToolCall; text: string } | undefined>;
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
  const steps: ToolStep[] = [...(work.steps ?? [])];
  const repeated = new Map<string, number>();
  let { memory, summarize } = work;
  let tokens = 0;
  let messages = 0;
  const spend = (more: number) => {
    tokens += more;
    work.onTokens(more);
  };
  /** Adds what the developer has said, if they have. `answer` is what the model was saying. */
  const listen = async (answer?: string) => {
    const said = work.news?.();
    if (said) {
      steps.push(told(`developer-${steps.length}-${++messages}`, "developer_says", said, answer));
      await work.onStep(steps, memory);
    }
    return Boolean(said);
  };
  const fit = async (): Promise<ToolStep[]> => {
    const covers = summarize ? tooMany(steps, memory, work.limit) : 0;
    if (covers) {
      const old = fitted(structuredClone(steps.slice(0, covers)), memory, work.limit);
      try {
        const { text, tokens: used } = await summarize!(old);
        spend(used);
        memory = { text, covers };
      } catch {
        work.signal.throwIfAborted();
        summarize = undefined; // it can go on without
      }
    }
    return fitted(steps, memory, work.limit);
  };
  for (let round = 1; ; round++) {
    const stopped = (work.used?.() ?? tokens) >= work.maxTokens ? "tokens" : round > work.maxRounds ? "rounds" : undefined;
    await listen();
    const reply = await work.send({ tools: work.names, steps: await fit(), last: Boolean(stopped) });
    work.signal.throwIfAborted();
    spend(reply.tokens);
    const calls = reply.calls ?? [];
    if (stopped) {
      return { text: reply.answer, tokens, stopped };
    }
    if (!calls.length) {
      if (await listen(reply.answer)) {
        continue; // it was finishing, and there is something else
      }
      const wrong = (await work.verify()) ?? (await work.review?.());
      work.signal.throwIfAborted();
      if (!wrong) {
        if (await listen(reply.answer)) {
          continue;
        }
        return { text: reply.answer, tokens };
      }
      steps.push({ text: reply.answer, calls: [wrong.call], results: [{ id: wrong.call.id, text: wrong.text }] });
      await work.onStep(steps, memory);
      continue;
    }
    const room = Math.max(MIN_ROOM, Math.floor((work.limit * 0.4) / calls.length));
    const results: ToolStep["results"] = [];
    for (const call of calls) { // one at a time: a change comes before the check that follows it
      const { text } = await work.run(call, room, work.signal);
      work.signal.throwIfAborted();
      const key = JSON.stringify([call.name, call.arguments, text]);
      const times = (repeated.get(key) ?? 0) + 1;
      repeated.set(key, times);
      results.push({ id: call.id, text: times < SAME_AGAIN ? text : `${text}\n(You have done exactly this ${times} times with the same result: try something else, or finish and explain.)` });
    }
    steps.push({ text: reply.answer, calls, results });
    await work.onStep(steps, memory);
  }
}

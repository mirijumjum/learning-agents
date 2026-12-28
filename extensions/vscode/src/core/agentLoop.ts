// The agent's work: the model asks for something, it is done, it sees the result, and so on until it says it has
// finished; then the project is checked, and if that fails it goes on. The server keeps nothing between requests.
import type { AskResponse, ToolCall, ToolStep, ToolUse } from "./models";
import type { ToolResult } from "./toolbox";

const LEFT_OUT = "(left out to save space: ask for it again if you need it)";
/** Arguments longer than this (the content of a file) are left out of old steps too. */
const LONG_ARGUMENT = 400;
const MIN_ROOM = 1500;
const SAME_AGAIN = 3;

export interface Work {
  send(use: ToolUse): Promise<AskResponse>;
  run(call: ToolCall, limit: number, signal: AbortSignal): Promise<ToolResult>;
  /** Tries what was done, if it is needed: the check that ran and its result, for the model to go on from. */
  verify(): Promise<{ call: ToolCall; text: string } | undefined>;
  /** Reviews what was done, once it works: what it found, for the model to fix. Undefined: nothing, or it is not wanted. */
  review?(): Promise<{ call: ToolCall; text: string } | undefined>;
  names: string[];
  /** Characters the steps may add up to. The oldest are cut down to stay below. */
  limit: number;
  maxRounds: number;
  maxTokens: number;
  signal: AbortSignal;
  /** The steps of an earlier time, to go on from them. */
  steps?: ToolStep[];
  /** Told after each step, with all of them. */
  onStep(steps: readonly ToolStep[]): Promise<void>;
  /** What each request used. */
  onTokens(tokens: number): void;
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

export async function runAgent(work: Work): Promise<Finished> {
  const steps: ToolStep[] = [...(work.steps ?? [])];
  const repeated = new Map<string, number>();
  let tokens = 0;
  for (let round = 1; ; round++) {
    const stopped = tokens >= work.maxTokens ? "tokens" : round > work.maxRounds ? "rounds" : undefined;
    makeRoom(steps, work.limit);
    const reply = await work.send({ tools: work.names, steps, last: Boolean(stopped) });
    work.signal.throwIfAborted();
    tokens += reply.tokens;
    work.onTokens(reply.tokens);
    const calls = reply.calls ?? [];
    if (stopped) {
      return { text: reply.answer, tokens, stopped };
    }
    if (!calls.length) {
      const wrong = (await work.verify()) ?? (await work.review?.());
      work.signal.throwIfAborted();
      if (!wrong) {
        return { text: reply.answer, tokens };
      }
      steps.push({ text: reply.answer, calls: [wrong.call], results: [{ id: wrong.call.id, text: wrong.text }] });
      await work.onStep(steps);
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
    await work.onStep(steps);
  }
}

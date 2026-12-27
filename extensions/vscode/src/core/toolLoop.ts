// The conversation with a model that uses tools: it asks for some, they are run here, it is sent what they found,
// and so on until it answers. The server keeps nothing, so every request carries all the steps so far.
import type { SourceFile, ToolCall, ToolStep, ToolUse } from "./models";
import type { ToolResult } from "./toolbox";

/** Requests to the model for one message; in the last one it has to answer with what it knows. */
export const MAX_ROUNDS = 15;
/** The files a request may carry (the server's limit). */
const MAX_OPENED = 60;
/** With less room than this for results, it is not worth looking any further. */
const MIN_ROOM = 1500;

export interface Tools {
  names: string[];
  /** Characters all the results of a message may add up to. */
  limit: number;
  run(call: ToolCall, limit: number, signal: AbortSignal): Promise<ToolResult>;
  /** Told of every call before it runs. */
  onCall(call: ToolCall): void;
}

export interface Outcome<R> {
  reply: R;
  tokens: number;
  /** The files the model read whole. */
  opened: SourceFile[];
}

/** Sends a request as many times as the model needs. Without tools, once. */
export async function askWithTools<R extends { tokens: number; calls?: ToolCall[]; text?: string }>(
  send: (use: ToolUse) => Promise<R>,
  tools: Tools | undefined,
  signal: AbortSignal,
): Promise<Outcome<R>> {
  if (!tools) {
    const reply = await send({});
    return { reply, tokens: reply.tokens, opened: [] };
  }
  const steps: ToolStep[] = [];
  const opened = new Map<string, SourceFile>();
  const asked = new Set<string>();
  let tokens = 0;
  let room = tools.limit;
  for (let round = 1; ; round++) {
    const last = round >= MAX_ROUNDS || room < MIN_ROOM;
    const reply = await send({ tools: tools.names, steps, last, opened: [...opened.values()] });
    tokens += reply.tokens;
    const calls = reply.calls ?? [];
    if (!calls.length || last) {
      return { reply, tokens, opened: [...opened.values()] };
    }
    const share = Math.floor(room / calls.length);
    const results = await Promise.all(calls.map(async (call) => {
      const key = JSON.stringify([call.name, call.arguments]);
      if (asked.has(key)) {
        return { id: call.id, text: "You already asked for this: the answer is above." };
      }
      asked.add(key);
      tools.onCall(call);
      const result = await tools.run(call, share, signal);
      if (result.opened && (opened.size < MAX_OPENED || opened.has(result.opened.path))) {
        opened.set(result.opened.path, result.opened);
      }
      return { id: call.id, text: result.text };
    }));
    signal.throwIfAborted();
    room -= results.reduce((sum, r) => sum + r.text.length, 0);
    steps.push({ text: reply.text ?? "", calls, results });
  }
}

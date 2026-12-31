// An agent that says and does what a script tells, instead of a model.
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Suite } from "./suite";

export type Reply = { answer?: string; calls?: any[] };
type Request = { steps: Array<{ results: Array<{ text: string }> }> };
type Script = Array<Reply | ((request: Request) => Reply)>;
type Answers = Array<{ value: string; text?: string }>;

/** Runs a task with the agent of the script, and answers what it asks. */
export function agentRunner({ controller, state }: Suite) {
  return async (task: string, script: Script, answers: Answers = [], helper?: (request: any) => Reply) => {
    const client = await controller.ensureConnected() as any;
    const stream = client.agentStream;
    const requests: any[] = [];
    const prompts: any[] = [];
    client.agentStream = async (request: any) => {
      if (request.activity === "helper" && helper) {
        return { answer: "", tokens: 1, ...helper(request) };
      }
      requests.push(structuredClone(request));
      const next = script.shift() ?? { answer: "Done." };
      return { answer: "", tokens: 10, ...(typeof next === "function" ? next(request) : next) };
    };
    const watching = setInterval(() => {
      const { prompt } = state();
      if (prompt && answers.length) {
        prompts.push(prompt);
        void controller.handle({ type: "answer", id: prompt.id, ...answers.shift()! });
      }
    }, 50);
    try {
      await controller.tabs.setMode("agent");
      await controller.messenger.run(task);
      return { requests, prompts, last: (n: number) => requests.at(-1).steps.at(n).results.map((r: { text: string }) => r.text) };
    } finally {
      clearInterval(watching);
      client.agentStream = stream;
    }
  };
}

/** One call to a tool, as the model makes it. */
export const act = (name: string, args: object = {}) => ({ id: `${name}-${Math.random()}`, name, arguments: args });

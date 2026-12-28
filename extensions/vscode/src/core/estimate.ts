// What a task of the agent usually takes, from those already done in this project with the same level.

export interface DoneTask {
  level: string;
  tokens: number;
  seconds: number;
}

export interface Estimate {
  /** How many tasks it comes from. */
  tasks: number;
  tokens: [number, number];
  seconds: [number, number];
}

const KEPT = 60;
const LATEST = 20;
/** Fewer say nothing. */
const MIN_TASKS = 3;

export function addDone(done: DoneTask[], task: DoneTask): DoneTask[] {
  return [...done, task].slice(-KEPT);
}

/** What the middle half of the latest tasks took: one that was very long or very short does not count. */
export function estimate(done: DoneTask[], level: string): Estimate | undefined {
  const alike = done.filter((task) => task.level === level).slice(-LATEST);
  if (alike.length < MIN_TASKS) {
    return undefined;
  }
  const middle = (values: number[]): [number, number] => {
    const sorted = values.sort((a, b) => a - b);
    return [sorted[Math.floor((sorted.length - 1) * 0.25)], sorted[Math.ceil((sorted.length - 1) * 0.75)]];
  };
  return { tasks: alike.length, tokens: middle(alike.map((t) => t.tokens)), seconds: middle(alike.map((t) => t.seconds)) };
}

// How much the agent puts into a task, in one choice: each level is a value for every one of these settings.
import type { ModelTier } from "./models";

export interface AgentEffort {
  agentPlan: boolean;
  agentReview: boolean;
  agentTestFirst: boolean;
  agentHelpers: boolean;
  agentMixModels: boolean;
  agentModel: ModelTier;
  agentMaxTokens: number;
}

export type Level = "quick" | "balanced" | "thorough";

/** The defaults of the settings are those of "balanced". */
export const LEVELS: Record<Level, AgentEffort> = {
  quick: { agentPlan: false, agentReview: false, agentTestFirst: false, agentHelpers: false, agentMixModels: false, agentModel: "fast", agentMaxTokens: 500_000 },
  balanced: { agentPlan: true, agentReview: true, agentTestFirst: true, agentHelpers: false, agentMixModels: true, agentModel: "strong", agentMaxTokens: 2_000_000 },
  thorough: { agentPlan: true, agentReview: true, agentTestFirst: true, agentHelpers: true, agentMixModels: false, agentModel: "strong", agentMaxTokens: 5_000_000 },
};

export function isLevel(value: unknown): value is Level {
  return typeof value === "string" && Object.hasOwn(LEVELS, value);
}

/** The level these settings are, or "custom". `unseen` are those that do nothing now, so they do not count. */
export function levelOf(now: AgentEffort, unseen: ReadonlyArray<keyof AgentEffort> = []): Level | "custom" {
  const names = (Object.keys(LEVELS.balanced) as Array<keyof AgentEffort>).filter((name) => !unseen.includes(name));
  return (Object.keys(LEVELS) as Level[]).find((level) => names.every((name) => LEVELS[level][name] === now[name])) ?? "custom";
}

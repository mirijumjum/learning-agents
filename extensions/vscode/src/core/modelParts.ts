// Which of the server's two models does each part of the agent's work.
import type { ModelTier } from "./models";

/** "search" and "simple" are what it gives to its helpers. */
export type Part = "plan" | "work" | "review" | "search" | "simple";

/** The powerful model plans and reviews, the fast one searches and does what is simple, and the chosen one does the rest. */
export function modelFor(part: Part, chosen: ModelTier): ModelTier {
  switch (part) {
    case "plan":
    case "review":
      return "strong";
    case "search":
    case "simple":
      return "fast";
    case "work":
      return chosen;
  }
}

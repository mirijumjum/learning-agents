// The two tabs of the panel, Chat and Agent, and the mode in which each one sends its next message.
import type { Controller } from "./controller";
import { AGENT_MODES, ModeId, MODES } from "./host";

/** Which tab is on screen and the mode of each one. */
export class Tabs {
  /** The mode of each tab. */
  chatMode: ModeId = "ask";
  agentMode: ModeId = "agent";

  constructor(private readonly controller: Controller) {}

  get mode(): ModeId {
    const { agent, entries } = this.controller.history.current;
    return !agent ? this.chatMode : entries.length ? "agent" : this.agentMode; // a task goes on with the agent
  }

  /** Chooses the mode of the next message, in its tab. */
  async setMode(mode: ModeId): Promise<void> {
    if (!MODES.some((m) => m.id === mode)) {
      return;
    }
    if (AGENT_MODES.includes(mode)) {
      this.agentMode = mode;
    } else {
      this.chatMode = mode;
    }
    if (!this.holds(mode)) {
      await this.show(AGENT_MODES.includes(mode) ? "agent" : "chat");
    }
    this.controller.notify();
  }

  holds(mode: ModeId): boolean {
    return AGENT_MODES.includes(mode) === Boolean(this.controller.history.current.agent);
  }

  /** The Agent tab opens at its list of tasks, and the Chat tab at the chat that was open. */
  async show(tab: string): Promise<void> {
    if (tab === "agent") {
      this.controller.history.newThread(new Date(), true);
    } else {
      this.controller.history.switchToChat();
    }
    await this.controller.pages.show("");
    await this.controller.chatOpened();
  }
}

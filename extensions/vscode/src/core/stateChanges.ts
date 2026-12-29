// What the panel draws is sent to it once; then, only the parts that change. An answer that is being written does not
// carry the whole conversation with each word.

export interface StateChanges {
  /** The parts that are new or not as they were. */
  state: Record<string, unknown>;
  /** Parts that are no longer there. */
  gone: string[];
  /** The messages of `state.history` go from this one on: those before are as they were. */
  from: number;
}

export class StateSender {
  private sent = new Map<string, string>();
  private messages: string[] = [];

  /** The panel starts again, and has nothing. */
  reset(): void {
    this.sent.clear();
    this.messages = [];
  }

  changes({ history, ...rest }: { history: unknown[]; [part: string]: unknown }): StateChanges {
    const parts = new Map(Object.entries(rest).flatMap(([name, value]) => (value === undefined ? [] : [[name, JSON.stringify(value)] as const])));
    const messages = history.map((entry) => JSON.stringify(entry));
    const state = Object.fromEntries([...parts].filter(([name, text]) => this.sent.get(name) !== text).map(([name]) => [name, rest[name]]));
    const gone = [...this.sent.keys()].filter((name) => !parts.has(name));
    let from = 0;
    while (from < messages.length && messages[from] === this.messages[from]) {
      from++;
    }
    if (from < messages.length || from < this.messages.length || !this.sent.size) {
      state.history = history.slice(from);
    }
    this.sent = parts;
    this.messages = messages;
    return { state, gone, from };
  }
}

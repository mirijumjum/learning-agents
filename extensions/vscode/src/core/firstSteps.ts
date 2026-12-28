// The first three steps with Patogramer: they show until they are done or the developer skips them.

/** What is known of them; kept for every project. */
export interface FirstStepsRecord {
  asked?: boolean;
  kept?: boolean;
  /** Done, skipped, or somebody who already knew it. */
  over?: boolean;
}

export class FirstSteps {
  /** `experienced`: there were conversations before this existed. */
  constructor(private readonly read: () => FirstStepsRecord | undefined, private readonly write: (record: FirstStepsRecord) => void, experienced: boolean) {
    if (!read()) {
      write({ over: experienced });
    }
  }

  mark(change: FirstStepsRecord): void {
    const before = this.read() ?? {};
    if (!before.over && Object.entries(change).some(([key, value]) => before[key as keyof FirstStepsRecord] !== value)) {
      const now = { ...before, ...change };
      this.write({ ...now, over: now.over || Boolean(now.asked && now.kept) });
    }
  }

  /** What is done; undefined if there is nothing to show. */
  view(connected: boolean): { connected: boolean; asked: boolean; kept: boolean } | undefined {
    const { over, asked, kept } = this.read() ?? {};
    return over ? undefined : { connected, asked: Boolean(asked), kept: Boolean(kept) };
  }
}

// The suggestions while typing: whether they are paused, and how many are accepted. Only numbers, on this computer.

export type SuggestionCount = "shown" | "accepted" | "nextShown" | "nextAccepted" | "tokens";
export type SuggestionCounts = Record<SuggestionCount, number>;
/** The numbers of each day ("2026-12-28"). */
export type SuggestionDays = Record<string, Partial<SuggestionCounts>>;

const KEPT_DAYS = 30;
const DAYS = 7;
export const PAUSE_MS = 3600_000;

const dayOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const daysBefore = (now: Date, days: number) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));

export class Suggestions {
  private pausedUntil = 0;

  constructor(private readonly load: () => SuggestionDays | undefined, private readonly save: (days: SuggestionDays) => void) {}

  count(what: SuggestionCount, much = 1, now = new Date()): void {
    if (much <= 0) {
      return;
    }
    const first = daysBefore(now, KEPT_DAYS);
    const days: SuggestionDays = Object.fromEntries(Object.entries(this.load() ?? {}).filter(([day]) => day >= first));
    const today = dayOf(now);
    days[today] = { ...days[today], [what]: (days[today]?.[what] ?? 0) + much };
    this.save(days);
  }

  /** The last seven days, today included. */
  week(now = new Date()): SuggestionCounts {
    const first = daysBefore(now, DAYS - 1);
    const total: SuggestionCounts = { shown: 0, accepted: 0, nextShown: 0, nextAccepted: 0, tokens: 0 };
    for (const [day, counts] of Object.entries(this.load() ?? {})) {
      if (day >= first) {
        for (const what of Object.keys(total) as SuggestionCount[]) {
          total[what] += counts[what] ?? 0;
        }
      }
    }
    return total;
  }

  pause(on: boolean, now = Date.now()): void {
    this.pausedUntil = on ? now + PAUSE_MS : 0;
  }

  /** When they come back, if they are paused. */
  paused(now = Date.now()): number | undefined {
    return this.pausedUntil > now ? this.pausedUntil : undefined;
  }
}

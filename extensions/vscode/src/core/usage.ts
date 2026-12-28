// The report of what each person has used, as a file for a spreadsheet (the same as the server's `devfactory usage --csv`).
import type { UsageReport } from "./models";

export function usageCsv(report: UsageReport): string {
  const lines = ["user,kind,messages,tokens"];
  for (const { user, kinds } of report.users ?? []) {
    // The name could start with a character that a spreadsheet takes for a formula.
    const name = `${/^[=+\-@]/.test(user) ? "'" : ""}${user}`.replace(/"/g, '""');
    lines.push(...kinds.map((k) => `"${name}",${k.kind},${k.messages},${k.tokens}`));
  }
  return `${lines.join("\n")}\n`;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Two days in order, or undefined if they are not days. */
export function dayRange(from: string, to: string): { from: string; to: string } | undefined {
  if (!DAY.test(from) || !DAY.test(to)) {
    return undefined;
  }
  return from <= to ? { from, to } : { from: to, to: from };
}

/** A day some days later, or earlier. */
export function addDays(from: string, days: number): string {
  const [year, month, date] = from.split("-").map(Number);
  return day(new Date(year, month - 1, date + days));
}

/** The last day of the week that is shown: today, or whole weeks before. */
export function weekEnd(weeksAgo: number, now = new Date()): string {
  return addDays(day(now), -7 * weeksAgo);
}

const day = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

/** From the first of this month until today. */
export function thisMonth(now = new Date()): { from: string; to: string } {
  return { from: day(new Date(now.getFullYear(), now.getMonth(), 1)), to: day(now) };
}

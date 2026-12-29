// The code in grey while the developer goes on typing it: what is left of it, without asking again.

/** Only the last part of a file is compared. With this much in common, it is the same place. */
const ENOUGH = 1000;

/** A suggestion, and the code around the cursor when it was made. */
export interface Suggested {
  before: string;
  after: string;
  text: string;
}

/**
 * What is left of a suggestion if what was typed since is its beginning. The code before the cursor is only the end of
 * what there is, so in a long file its beginning moves as the developer types.
 */
export function leftOf({ before, after, text }: Suggested, now: { before: string; after: string }): string | undefined {
  if (now.after !== after) {
    return undefined;
  }
  for (let typed = 1; typed < text.length; typed++) {
    const same = now.before.slice(0, -typed);
    if (now.before.endsWith(text.slice(0, typed)) && (same === before || (same.length >= ENOUGH && before.endsWith(same)))) {
      return text.slice(typed);
    }
  }
  return undefined;
}

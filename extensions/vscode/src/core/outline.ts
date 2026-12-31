// What a file has inside, with its lines: enough to choose which ones to read.

export interface OutlineItem {
  kind: string;
  name: string;
  /** From 1, both included. */
  start: number;
  end?: number;
  depth: number;
}

const MAX_ITEMS = 400;
const WORDS = "(?:(?:export|default|public|private|protected|internal|static|sealed|abstract|partial|readonly|async|final|open|override|virtual|declare|pub|unsafe|extern|data|inline|suspend) )*";
/** A name after a word that says what it is: most languages have them. */
const NAMED = new RegExp(String.raw`^(\s*)${WORDS}(class|interface|struct|enum|record|trait|object|namespace|module|def|function|func|fun|fn|sub)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$.]*)`, "i");
const HEADING = /^(#{1,6})\s+(\S.*)$/;

/** For the files that no language extension knows. It only sees where each thing starts, and not everything. */
export function outlineOf(text: string, markdown = false): OutlineItem[] {
  const items: OutlineItem[] = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (markdown) {
      fenced = /^\s*(```|~~~)/.test(line) ? !fenced : fenced;
      const heading = fenced ? null : HEADING.exec(line);
      if (heading) {
        items.push({ kind: "heading", name: heading[2].trim(), start: i + 1, depth: heading[1].length - 1 });
      }
      return;
    }
    const found = NAMED.exec(line.slice(0, 300));
    if (found) {
      items.push({ kind: found[2].toLowerCase(), name: found[3], start: i + 1, depth: Math.min(6, Math.floor(found[1].replace(/\t/g, "    ").length / 4)) });
    }
  });
  return items;
}

export function outlineText(path: string, lines: number, items: OutlineItem[]): string {
  if (!items.length) {
    return `${path} has ${lines} lines, and no names were found in it. Read the lines you need.`;
  }
  const shown = items.slice(0, MAX_ITEMS).map(({ kind, name, start, end, depth }) => `${"  ".repeat(depth)}${end && end !== start ? `${start}-${end}` : start}: ${kind} ${name}`);
  const more = items.length > MAX_ITEMS ? `\n(and ${items.length - MAX_ITEMS} more)` : "";
  return `${path}, ${lines} lines:\n${shown.join("\n")}${more}`;
}

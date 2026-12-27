// Files named in the chat ("src/Calc.cs:12"), to open them with a click.

export interface FileLink {
  path: string;
  /** 1-based. */
  line: number;
}

/** Names that may be files: with an extension, and maybe folders before and a line (":12", ":12-18" or "#L12") after. */
const CANDIDATE = /(?<![\p{L}\p{N}_/\\.:@-])(?:\.{0,2}[\p{L}\p{N}_@-][\p{L}\p{N}_.@-]*[\\/]|\.[\\/])*[\p{L}\p{N}_.@-]*\.[\p{L}\p{N}]{1,12}(?:(?::|#L)\d+(?:[-–]L?\d+)?)?(?![\p{L}\p{N}_])/gu;

/**
 * The file and line a name means, or undefined if there is no such file. A name without its folder is looked
 * for among `known` (the files that went with the message), if only one has it.
 */
export function resolveLink(text: string, known: readonly string[], exists: (relative: string) => boolean): FileLink | undefined {
  const [, name, line] = /^(.*?)(?:(?::|#L)(\d+)(?:[-–]L?\d+)?)?$/su.exec(text)!;
  const path = name.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!path) {
    return undefined;
  }
  const at = Math.max(1, Number(line ?? 1));
  if (exists(path)) {
    return { path, line: at };
  }
  const same = known.filter((k) => k.toLowerCase().endsWith(`/${path.toLowerCase()}`) && exists(k));
  return same.length === 1 ? { path: same[0], line: at } : undefined;
}

/** The names in a text that are files, as they are written in it. */
export function findLinks(text: string, known: readonly string[], exists: (relative: string) => boolean, max = 60): string[] {
  // Between backquotes, any name: also with spaces or parentheses.
  const quoted = [...text.matchAll(/`([^`\n]{1,300})`/g)].map((m) => m[1]);
  const names = new Set([...(text.match(CANDIDATE) ?? []), ...quoted]);
  return [...names].slice(0, max * 3).filter((name) => resolveLink(name, known, exists)).slice(0, max);
}

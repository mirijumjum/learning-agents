/** With more stars, comparing could take forever. */
const MAX_STARS = 6;

/** Tells the paths that are like `*.cs` or `src/**\/*.{ts,tsx}`. Without a folder, only the name counts. Undefined: it cannot be understood. */
export function globMatcher(pattern: string): ((path: string) => boolean) | undefined {
  const wanted = pattern.trim().replace(/\\/g, "/").replace(/^(\.?\/)+/, "").replace(/\*{3,}/g, "**");
  if (!wanted || wanted.length > 200 || (wanted.match(/\*+/g) ?? []).length > MAX_STARS) {
    return undefined;
  }
  let depth = 0;
  const source = wanted.replace(/\*\*\/|\*\*|\*|\?|[{},]|[^\w/]/g, (part) => {
    switch (part) {
      case "**/": return "(?:.*/)?";
      case "**": return ".*";
      case "*": return "[^/]*";
      case "?": return "[^/]";
      case "{": depth++; return "(?:";
      case "}": depth--; return ")";
      case ",": return depth > 0 ? "|" : ",";
      default: return `\\${part}`;
    }
  });
  try {
    const like = new RegExp(`^${source}$`, "i");
    return (path) => like.test(wanted.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1));
  } catch {
    return undefined; // braces that do not match
  }
}

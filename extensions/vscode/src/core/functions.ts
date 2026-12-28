// The functions of a file that get buttons above them.

/** A function, method or class, with its lines (0-based, both included). */
export interface CodeBlock {
  name: string;
  /** The line of the name: the buttons go above it. */
  line: number;
  start: number;
  end: number;
}

/** Where the buttons appear: only at the function with the cursor, at every one, or nowhere. */
export type FunctionButtons = "cursor" | "all" | "off";

export function functionButtons(value: string | undefined): FunctionButtons {
  return value === "all" || value === "off" ? value : "cursor";
}

/** The smallest one around a line. */
export function blockAt(blocks: CodeBlock[], line: number): CodeBlock | undefined {
  return blocks.filter((b) => b.start <= line && line <= b.end).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
}

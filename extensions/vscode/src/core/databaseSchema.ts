// The tables of the project's database, as a command of the developer writes them (sqlite3 app.db .schema, pg_dump
// --schema-only...). So it works with any database, and its password is a matter of that command: the model never sees it.
import { startProgram, stripAnsi } from "./check";
import { ToolError } from "./toolbox";

const MAX_MS = 60_000;
const MAX_OUTPUT = 3_000_000;
/** Data, if the command also writes it: the rows of a table do not leave this computer. */
const DATA = /^\s*(?:insert\s+into|copy\s+\S+.*from\s+stdin|replace\s+into|merge\s+into|update|delete\s+from)\b/i;

export async function readSchema(command: string, folder: string, signal: AbortSignal, maxMs = MAX_MS): Promise<string> {
  let output = "";
  let stopped = "";
  const program = startProgram(command, folder, process.env); // the developer's own command: with their credentials
  const stop = (why: string) => {
    stopped = why;
    program.stop();
  };
  program.onOutput((text) => {
    output += text;
    if (output.length > MAX_OUTPUT) {
      stop("it writes too much");
    }
  });
  const timer = setTimeout(() => stop(`it did not end in ${Math.round(maxMs / 1000)} seconds`), maxMs);
  const cancel = () => stop("cancelled");
  signal.addEventListener("abort", cancel);
  try {
    const code = await program.ended;
    signal.throwIfAborted();
    if (stopped || code !== 0) { // its output may say who connects, and where: the developer can see it by running it
      throw new ToolError(`the developer's command that writes the schema failed (${stopped || `exit code ${code}`}). Go on without it, and tell them to look at the setting databaseSchemaCommand.`);
    }
    return stripAnsi(output);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

/** The parts of a schema (what goes up to a semicolon at the end of a line, or an empty line) with a text, and without data. */
export function schemaParts(schema: string, contains: string | undefined): string {
  let copying = false;
  const parts: string[] = [];
  let hidden = 0;
  for (const part of schema.replace(/\r\n/g, "\n").split(/(?<=;)[ \t]*\n|\n[ \t]*\n/)) {
    const code = part.split("\n").filter((line) => !/^\s*(--.*)?$/.test(line)).join("\n");
    if (copying || DATA.test(code)) {
      hidden++;
      copying = copying ? !/^\\\.\s*$/m.test(part) : /^\s*copy\b/i.test(code) && !/^\\\.\s*$/m.test(part);
    } else if (code && !/^\s*(set|begin|commit|pragma|go|use|print)\b/i.test(code)) {
      parts.push(code);
    }
  }
  const wanted = contains?.toLowerCase();
  const found = parts.filter((part) => !wanted || part.toLowerCase().includes(wanted));
  if (!found.length) {
    return wanted ? `Nothing in the schema contains "${contains}".` : "The schema is empty.";
  }
  return `${found.join("\n\n")}${hidden ? "\n\n(what looked like data is not shown)" : ""}`;
}

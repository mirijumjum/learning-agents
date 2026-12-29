// A proposal while the model writes it (the format is that of server/src/devfactory/instructions/assist_propose.md): what
// it is going to do and the code it is writing, for the developer to see that it goes on.

const LAST_LINES = 12;
const BLOCK = /^=== (FILE|EDIT|DELETE): *(.+?) *===[ \t]*$/;

/** What is shown, as Markdown: the summary, the files so far and the end of what is being written in the last one. */
export function proposalSoFar(written: string): string {
  const lines = written.replace(/\r\n/g, "\n").split("\n");
  if (/^=/.test(lines.at(-1)!)) {
    lines.pop(); // a mark that is not whole yet
  }
  const summary: string[] = [];
  const files: string[] = [];
  let code: string[] | undefined;
  let quoting = false;
  for (const line of lines) {
    const block = BLOCK.exec(line);
    if (block) {
      files.push(block[2]);
      code = block[1] === "DELETE" ? undefined : [];
      quoting = block[1] === "EDIT";
    } else if (/^=== (OLD|NEW) ===[ \t]*$/.test(line)) {
      quoting = line.includes("OLD");
    } else if (/^=== END (FILE|EDIT) ===[ \t]*$/.test(line)) {
      code = undefined;
    } else if (!files.length) {
      summary.push(line);
    } else if (code && !quoting) { // the lines that go are not shown
      code.push(line.replace(/^(\s*)```/, "$1\u200b```"));
    }
  }
  return [
    summary.join("\n").replace(/^\s*SUMMARY:\s*/i, "").trim(),
    files.map((file) => `- \`${file}\``).join("\n"),
    code?.some((line) => line.trim()) ? ["```", ...code.slice(-LAST_LINES), "```"].join("\n") : "",
  ].filter(Boolean).join("\n\n");
}

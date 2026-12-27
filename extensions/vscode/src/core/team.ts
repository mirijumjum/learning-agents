// What the team shares, kept on the server: rules the models follow and commands that anyone can run with /name.
import type { TeamItem } from "./models";

export const COMMAND_MODES = ["ask", "agent", "edit", "tests", "fix", "refactor", "document"];
const COMMAND = /^\/([a-z0-9][a-z0-9-]{0,39})(?:\s+([\s\S]*))?$/;

/** The message a command stands for, with what was typed after its name in the place of {input}. */
export function expandCommand(text: string, items: readonly TeamItem[]): { mode: string; text: string } | undefined {
  const [, name, input = ""] = COMMAND.exec(text.trim()) ?? [];
  const command = name && items.find((item) => item.kind === "command" && item.name === name);
  if (!command) {
    return undefined; // a message that starts with "/", such as a route
  }
  const typed = input.trim();
  const full = command.text.includes("{input}") ? command.text.split("{input}").join(typed) : [command.text, typed].filter(Boolean).join("\n\n");
  return { mode: command.mode, text: full };
}

/** The commands that may be used here. */
export function commandsFor(items: readonly TeamItem[], project: string): TeamItem[] {
  return items.filter((item) => item.kind === "command" && (!item.project || item.project.toLowerCase() === project.toLowerCase()));
}

/** A name as the server wants it: "Nuevo Endpoint" -> "nuevo-endpoint". */
export function cleanName(name: string): string {
  return name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

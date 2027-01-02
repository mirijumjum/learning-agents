#!/usr/bin/env node
// Patogramer in the terminal:
//   patogramer                       a conversation; /chat and /code change the mode
//   patogramer chat "a question"     answers and ends
//   patogramer code "a task"         does it, asks whether to keep the changes, and ends
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { pickLanguage, setLanguage, t } from "../core/i18n";
import { findRoot } from "../core/workspace";
import { connect } from "./connect";
import { Mode, Session } from "./session";
import { Terminal } from "./terminal";

const DEFAULT_URL = "http://127.0.0.1:8080";
const isMode = (value: string | undefined): value is Mode => value === "chat" || value === "code";

function usage(): string {
  return [
    "patogramer [chat|code] [\"...\"] [--url https://patolink.lan] [--demo]", "",
    t("  chat   asks about the project; it changes nothing"),
    t("  code   does a task in a copy of the project, and shows the changes before applying them"),
    t("The address can also be in PATOLINK_URL, and the API token in PATOLINK_API_TOKEN."),
  ].join("\n");
}

const help = () => t("/chat ask · /code program · /new another conversation · /exit leave · Ctrl+C stops what is running");

function useLanguage(): void {
  const language = pickLanguage(process.env.PATOGRAMER_LANGUAGE, Intl.DateTimeFormat().resolvedOptions().locale);
  const messages = path.join(__dirname, "..", "..", "l10n", `bundle.l10n.${language}.json`);
  setLanguage(language, language === "en" ? {} : (JSON.parse(fs.readFileSync(messages, "utf8")) as Record<string, string>));
}

async function main(): Promise<number> {
  useLanguage();
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { url: { type: "string" }, demo: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  const [first, ...rest] = positionals;
  if (values.help || (first !== undefined && !isMode(first))) {
    console.log(usage());
    return values.help ? 0 : 2;
  }
  const terminal = new Terminal();
  try {
    const root = findRoot(process.cwd(), process.cwd());
    const session = new Session(root, await connect(values.url ?? process.env.PATOLINK_URL ?? DEFAULT_URL, values.demo ?? false, terminal), terminal);
    const once = rest.join(" ").trim();
    if (once) {
      return (await send(session, terminal, first as Mode, once)) ? 0 : 1;
    }
    terminal.say(`Patogramer · ${root}\n${help()}`);
    await converse(session, terminal, isMode(first) ? first : "chat");
    return 0;
  } finally {
    terminal.close();
  }
}

async function converse(session: Session, terminal: Terminal, mode: Mode): Promise<void> {
  for (;;) {
    let text = (await terminal.message(`\n${mode}> `))?.trim();
    if (text === undefined) {
      return;
    }
    const command = /^\/(\w+)(?:\s+|$)/.exec(text);
    if (command) {
      const [all, name] = command;
      if (name === "exit") {
        return;
      }
      if (name === "new") {
        session.forget();
        continue;
      }
      if (!isMode(name)) {
        terminal.say(help());
        continue;
      }
      mode = name;
      text = text.slice(all.length); // "/code fix the test" changes the mode and does it
    }
    if (text) {
      await send(session, terminal, mode, text);
    }
  }
}

/** Does what is asked, until it ends or Ctrl+C stops it. Whether it went well. */
async function send(session: Session, terminal: Terminal, mode: Mode, text: string): Promise<boolean> {
  const task = new AbortController();
  const before = terminal.onInterrupt;
  // The second time, it leaves: the first one may be waiting for an answer.
  terminal.onInterrupt = () => (task.signal.aborted ? terminal.close() : task.abort());
  try {
    await session.send(mode, text, task.signal);
    return true;
  } catch (error) {
    terminal.error(task.signal.aborted ? t("Cancelled.") : messageOf(error));
    return false;
  } finally {
    terminal.onInterrupt = before;
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

main().then((code) => (process.exitCode = code), (error: unknown) => {
  console.error(messageOf(error));
  process.exitCode = 1;
});

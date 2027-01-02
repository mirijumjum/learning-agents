#!/usr/bin/env node
// Patogramer in the terminal:
//   patogramer                       the application; /chat and /code change the mode
//   patogramer chat "a question"     answers and ends
//   patogramer code "a task"         does it, asks whether to keep the changes, and ends
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { pickLanguage, setLanguage, t } from "../core/i18n";
import { ApiError } from "../core/serverClient";
import { findRoot } from "../core/workspace";
import { App, commands } from "./app";
import { connect } from "./connect";
import { Session } from "./session";
import { PlainText } from "./terminal";
import type { Message, Mode, Ui } from "./ui";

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

const help = () => [
  ...commands().map(({ value, about }) => `- \`${value}\` ${about}`), "",
  t("**Shift+Tab** changes between chat and program. **Alt+Enter** starts another line. **@** names a file, that goes with the message. **Esc** stops what is running. **Up** brings back what you wrote before."),
].join("\n");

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
  const root = findRoot(process.cwd(), process.cwd());
  let session: Session | undefined;
  const ui: Ui = process.stdin.isTTY && process.stdout.isTTY ? new App(async () => session?.files() ?? []) : new PlainText();
  try {
    ui.onInterrupt = () => ui.close();
    ui.working(t("Connecting…"));
    const connection = await connect(values.url ?? (process.env.PATOLINK_URL || DEFAULT_URL), values.demo ?? false, ui);
    ui.working(undefined);
    session = new Session(root, connection, ui);
    const mode = isMode(first) ? first : "chat";
    const once = rest.join(" ").trim();
    if (once) {
      return (await send(session, ui, { mode, text: once })) ? 0 : 1;
    }
    ui.welcome({ root, model: connection.model });
    await converse(session, ui, mode);
    return 0;
  } catch (error) {
    ui.working(undefined);
    ui.error(messageOf(error));
    if (error instanceof ApiError && error.status === 0) {
      ui.note(t("To try it with no server: patogramer --demo"));
    }
    return 1;
  } finally {
    ui.close();
  }
}

async function converse(session: Session, ui: Ui, mode: Mode): Promise<void> {
  for (;;) {
    const message = await ui.message(mode);
    if (!message) {
      return;
    }
    mode = message.mode;
    let text = message.text.trim();
    const command = /^\/(\w+)(?:\s+|$)/.exec(text);
    if (command) {
      const [all, name] = command;
      if (name === "exit") {
        return;
      }
      if (name === "new") {
        session.forget();
        ui.clear();
        continue;
      }
      if (!isMode(name)) {
        ui.say(help());
        continue;
      }
      mode = name;
      text = text.slice(all.length); // "/code fix the test" changes the mode and does it
    }
    if (text) {
      await send(session, ui, { mode, text });
    }
  }
}

/** Does what is asked, until it ends or the developer stops it. Whether it went well. */
async function send(session: Session, ui: Ui, message: Message): Promise<boolean> {
  const task = new AbortController();
  const before = ui.onInterrupt;
  // The second time, it leaves: the first one may not be enough.
  ui.onInterrupt = () => (task.signal.aborted ? ui.close() : task.abort());
  try {
    await session.send(message, task.signal);
    return true;
  } catch (error) {
    ui.error(task.signal.aborted ? t("Cancelled.") : messageOf(error));
    return false;
  } finally {
    ui.working(undefined);
    ui.onInterrupt = before;
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

main().then((code) => (process.exitCode = code), (error: unknown) => {
  console.error(messageOf(error));
  process.exitCode = 1;
});

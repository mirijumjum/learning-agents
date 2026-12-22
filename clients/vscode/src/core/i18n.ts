/**
 * Messages are written in English in the code. A bundle (l10n/bundle.l10n.<language>.json) maps each
 * English message to another language: the same format as vscode.l10n bundles, but usable from code
 * that does not load the vscode module, such as src/core and the tests.
 */
export type Language = "en" | "es";

export const LANGUAGES: readonly Language[] = ["en", "es"];

let bundle: Record<string, string> = {};
let language: Language = "en";

export function setLanguage(lang: Language, messages: Record<string, string> = {}): void {
  language = lang;
  bundle = messages;
}

export function getLanguage(): Language {
  return language;
}

/** The message in the current language, with {0}, {1}... replaced by `args`. */
export function t(message: string, ...args: Array<string | number>): string {
  const text = bundle[message] ?? message;
  return text.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = args[Number(index)];
    return value === undefined ? match : String(value);
  });
}

/** "auto" follows VS Code's display language (es, es-ES, es-419... are Spanish). */
export function pickLanguage(setting: string | undefined, displayLanguage: string): Language {
  if (setting === "en" || setting === "es") {
    return setting;
  }
  return displayLanguage.toLowerCase().startsWith("es") ? "es" : "en";
}

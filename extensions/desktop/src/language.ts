import { Language, pickLanguage, setLanguage } from "../../vscode/src/core/i18n";
import common from "../../vscode/l10n/bundle.l10n.es.json";
import own from "../l10n/es.json";

/** The texts of the window, besides those it shares with the extension. */
export function useLanguage(locale: string): { language: Language; bundle: Record<string, string> } {
  const language = pickLanguage(process.env.PATOGRAMER_LANGUAGE, locale);
  const bundle = language === "es" ? { ...common, ...own } : {};
  setLanguage(language, bundle);
  return { language, bundle };
}

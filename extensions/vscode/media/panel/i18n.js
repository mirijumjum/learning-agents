import { ui } from "./state.js";

/** "{0} file(s)" is "1 file" or "2 files" (as in core/i18n.ts). */
const agree = (text, args) => text.replace(/\((s|es|n)\)/g, (match, ending, at) => {
  const number = [...text.slice(0, at).matchAll(/\{(\d+)\}/g)].at(-1) || /\{(\d+)\}/.exec(text.slice(at));
  return !number ? match : String(args[Number(number[1])]) === "1" ? "" : ending;
});

/** The text in the panel's language, with {0}, {1}... replaced. */
export function t(message, ...args) {
  const text = agree(Object.prototype.hasOwnProperty.call(ui.bundle, message) ? ui.bundle[message] : message, args);
  return text.replace(/\{(\d+)\}/g, (match, index) => (args[Number(index)] === undefined ? match : String(args[Number(index)])));
}

export const compact = (n) => numbers(n, { notation: "compact", maximumFractionDigits: 1 });
export const numbers = (n, options) => new Intl.NumberFormat(ui.state.language || "en", options).format(n);
/** "1,234 tokens", or nothing when none were used (the demo, an old server). */
export const tokensOf = (n) => (n ? t("{0} tokens", numbers(n)) : "");

/** "3 messages". */
export const messages = (count) => t("{0} message(s)", numbers(count));
/** A part of a whole, as a percentage. */
export const share = (part, whole) => numbers(whole ? part / whole : 0, { style: "percent" });

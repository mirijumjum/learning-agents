import { post } from "../bridge.js";
import { button, el, link } from "../dom.js";
import { numbers, t, tokensOf } from "../i18n.js";
import { keep } from "../pieces.js";
import { time } from "../widgets.js";

/** The code in grey and the next edit: what is on, where, and how it goes. */
export function suggestionsPage(s) {
  const { on, next, nextAvailable, context, pausedUntil, language, off, week } = s.typing;
  const choice = (checked, name, label, hint, disabled) => el("div", { class: "choice" },
    el("label", { class: "check" }, el("input", { type: "checkbox", checked, disabled, onchange: (e) => post("setting", { name, value: e.target.checked }) }), label),
    el("p", { class: "hint" }, hint));
  const rate = (accepted, shown) => (shown ? t("{0} of {1} accepted ({2}%)", numbers(accepted), numbers(shown), Math.min(100, Math.round((100 * accepted) / shown))) : t("none yet"));
  const here = language && !off.includes(language);
  return [
    keep("typing choices", [on, next, nextAvailable, context], () => el("section", {},
      choice(on, "completions", t("Suggest code in grey while I type"), t("Tab accepts it and Esc takes it away. It asks the model very often, so it uses many more tokens.")),
      nextAvailable ? choice(next, "nextEdits", t("Suggest the next edit"), t("When you change something, it shows where else in the file it should change. Tab goes there, and Tab again accepts it."), !on) : null,
      choice(context, "completionsContext", t("Look at other files too"), t("It also sends pieces of the files yours uses or that are open, and your latest edits, so it uses the names that exist. Never files that may hold secrets."), !on))),
    on ? keep("typing where", [pausedUntil, language, off], () => el("section", {},
      el("h4", {}, t("When and where")),
      pausedUntil ? el("p", {}, t("Paused until {0}.", time(pausedUntil))) : null,
      el("div", { class: "row" },
        pausedUntil ? button(t("Resume now"), () => post("pauseSuggestions", { value: false }), { class: "small" }) : button(t("Pause for an hour"), () => post("pauseSuggestions", { value: true }), { class: "secondary small" }),
        here ? button(t("Not in {0}", language), () => post("suggestIn", { language, value: false }), { class: "secondary small" }) : null),
      off.length ? el("ul", { class: "off-languages" }, off.map((id) => el("li", {}, t("Off in {0}", id), " ", link(t("Turn on"), () => post("suggestIn", { language: id, value: true }))))) : null)) : null,
    keep("typing week", week, () => el("section", {},
      el("h4", {}, t("Your last 7 days")),
      el("p", {}, t("Code in grey"), ": ", el("strong", {}, rate(week.accepted, week.shown))),
      nextAvailable ? el("p", {}, t("Next edits"), ": ", el("strong", {}, rate(week.nextAccepted, week.nextShown))) : null,
      week.tokens ? el("p", {}, tokensOf(week.tokens)) : null,
      el("p", { class: "hint" }, t("Only you see this: it is counted on this computer. If you accept few, turn it off or pause it, and save tokens.")))),
  ];
}

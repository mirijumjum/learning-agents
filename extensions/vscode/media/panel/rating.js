import { post } from "./bridge.js";
import { button, el } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { ui } from "./state.js";

/** Whether it was any good. Pressing the same one again takes it back. */
export function rating(e) {
  if (!ui.state.rates || e.streaming) return null;
  const thumb = (good, sign, label) => button(sign, () => post("rate", { id: e.id, good }), { class: `thumb ${good ? "s-ok" : "s-bad"} ${e.rating === good ? "on" : ""}`, title: `${label}. ${t("Only the kind of work is counted: not your name, nor what you asked")}`, "aria-label": label, "aria-pressed": e.rating === good ? "true" : "false" });
  return el("span", { class: "rating", role: "group", "aria-label": t("Was it any good?") }, thumb(true, icon("thumb"), t("It was good")), thumb(false, icon("thumb", "bad"), t("It was not good")));
}

/** What is being said of the answers that were no good, by message: it is not lost when they are drawn again. */
const complaints = new Map();

/** An answer that was no good: what was wrong with it, to ask for another. */
export function complaint(e) {
  if (e.rating !== false || !ui.state.rates || e.streaming) return null;
  if (!e.again) return el("p", { class: "hint" }, t("The next answers will not take this one into account."));
  const said = complaints.get(e.id) || { reason: "", text: "" };
  complaints.set(e.id, said);
  const reasons = [
    ...(e.kind === "proposal" || e.kind === "agent" ? [["same", t("It changes nothing")]] : []),
    ["wrong", t("It has mistakes")], ["other", t("It is not what I asked for")],
    ...(e.kind === "answer" || e.kind === "review" ? [["vague", t("It is too general")]] : []),
  ];
  const chips = reasons.map(([id, label]) => button(label, () => {
    said.reason = said.reason === id ? "" : id;
    chips.forEach((chip, i) => chip.setAttribute("aria-pressed", String(reasons[i][0] === said.reason)));
  }, { class: "chip reason", "aria-pressed": String(said.reason === id) }));
  const words = el("textarea", { class: "comment", rows: "2", "aria-label": t("What was wrong, in your words"), placeholder: t("Tell it more, if you want…"), oninput: () => (said.text = words.value) });
  words.value = said.text;
  const send = () => {
    complaints.delete(e.id);
    post("again", { id: e.id, reason: said.reason, text: said.text });
  };
  words.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send();
    }
  });
  return el("div", { class: "complaint", role: "group", "aria-label": t("What was wrong?") },
    el("strong", {}, t("What was wrong?")), el("div", { class: "row" }, chips), words,
    el("div", { class: "row" }, button(t("Try again"), send, { class: "small", title: t("Asks for another answer, which takes the place of this one") }),
      el("span", { class: "hint" }, t("It takes the place of this answer."))));
}

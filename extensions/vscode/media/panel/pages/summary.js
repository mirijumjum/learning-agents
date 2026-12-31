import { post } from "../bridge.js";
import { button, el } from "../dom.js";
import { compact, t } from "../i18n.js";
import { icon } from "../icons.js";
import { allowanceBar, kindBars, ratingBars, trend } from "./usage.js";
import { keep } from "../pieces.js";

/** The week at a glance, for the managers: what was used, what fails and who is about to run out. */
export function summaryPage(s, p) {
  const week = p.week;
  const go = (weeks, label, sign, disabled) => button(sign, () => post("week", { weeks }), { class: "icon", title: label, "aria-label": label, disabled });
  const day = (text) => new Intl.DateTimeFormat(s.language || "en", { day: "numeric", month: "long" }).format(new Date(`${text}T00:00:00`));
  const figure = (now, before, label) => el("li", {}, el("strong", {}, compact(now)), el("span", {}, label), el("span", { class: "muted small-text" }, before ? trend(now, before) : t("nothing the week before")));
  return [
    week ? keep("summary week", [p.weeksAgo, week.from, week.to], () => el("div", { class: "row week" },
      go(p.weeksAgo + 1, t("The week before"), icon("back")), el("strong", {}, t("{0} to {1}", day(week.from), day(week.to))), go(p.weeksAgo - 1, t("The week after"), icon("next"), p.weeksAgo === 0))) : null,
    week ? keep("summary", [week, s.modes], () => el("div", {},
      el("ul", { class: "figures" },
        figure(week.tokens, week.before.tokens, t("tokens")), figure(week.messages, week.before.messages, t("messages")), figure(week.people, week.before.people, t("people"))),
      el("section", {}, el("h4", {}, t("Near their limit of this month")), week.near.length
        ? el("ul", { class: "near" }, week.near.map((n) => el("li", {}, el("strong", {}, n.user), allowanceBar(n))))
        : el("p", { class: "muted" }, t("Nobody is near it."))),
      ratingBars(s, week.ratings),
      el("section", {}, el("h4", {}, t("What it was used for")), week.kinds.length ? kindBars(s, week) : el("p", { class: "muted" }, t("Nothing was used in these days."))),
      button(t("See each person"), () => post("page", { page: "usage" }), { class: "secondary small" }))) : null,
  ];
}

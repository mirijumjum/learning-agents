import { planCard, promptCard, resumeCard } from "./agentCards.js";
import { post } from "./bridge.js";
import { button, el } from "./dom.js";
import { t } from "./i18n.js";
import { duck } from "./icons.js";
import { byline } from "./messageParts.js";
import { entry } from "./messages.js";
import { keep } from "./pieces.js";
import { openChanges, openClips, ui } from "./state.js";
import { firstSteps, welcome } from "./welcome.js";
import { badModel, dots, isOff } from "./widgets.js";

/** The messages already shown: only a new one comes in moving. */
const met = new Set();

/** What a message shows besides itself, to know when to draw it again. */
export function around(s, e) {
  if (e.role === "user") return [openClips.has(e.id), Boolean(s.busy), Boolean(ui.editing && ui.editing.id === e.id)];
  if (e.kind === "proposal") return e.live ? [s.rates, s.proposal, s.proposalMode, Boolean(s.busy), s.check, [...openChanges]] : [s.rates];
  return [Boolean(s.busy), s.rates];
}

export const drawn = (s, e) => keep(`entry ${e.id}`, [e, around(s, e)], () => {
  const node = entry(s, e);
  if (ui.arriving && !met.has(e.id)) node.classList.add("arrives");
  met.add(e.id);
  return node;
});

/** "Today", "Yesterday" or the date. */
function dayOf(date) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  return days === 0 ? t("Today") : days === 1 ? t("Yesterday") : date.toLocaleDateString(document.documentElement.lang || undefined, { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}

export function chatList(s) {
  const list = [];
  if (!s.history.length && !s.busy) {
    list.push(keep("welcome", [s.context.active && s.context.active.path, isOff(s.connection), badModel(s.connection), s.connection.connected, s.connection.signIn, s.firstSteps, s.guide, s.moment, s.failure && s.failure.command], () => welcome(s)));
  }
  let before = t("Today"); // a conversation of today says nothing
  for (const e of s.history) {
    const date = new Date(e.time);
    const day = isNaN(date) ? before : dayOf(date);
    if (day !== before) list.push(keep(`day ${e.id}`, day, () => el("div", { class: "note day" }, el("span", {}, day))));
    before = day;
    list.push(drawn(s, e));
  }
  list.push(...atTheEnd(s));
  if (s.history.length && s.firstSteps && !s.busy) {
    list.push(keep("first steps", [s.firstSteps, s.context.active && s.context.active.path, s.connection.signIn], () => firstSteps(s)));
  }
  return list;
}

/** What goes after the messages: what it is doing, what it asks and whether it can go on. */
function atTheEnd(s) {
  const list = [];
  const last = s.history[s.history.length - 1];
  if (s.busy && (s.turn || !(last && last.streaming))) {
    list.push(keep("busy", s.busy, () => el("div", { class: "msg assistant busy", role: "status" },
      el("div", { class: "body" }, byline("Patogramer", "", 0, duck("work")), el("div", { class: "bubble" },
        dots(), el("span", { class: "muted" }, s.busy),
        button(t("Cancel"), () => post("cancel"), { class: "secondary small" }))))));
  }
  if (s.waiting) {
    list.push(keep("waiting", s.waiting, () => el("div", { class: "row" }, el("span", { class: "muted" }, s.waiting.paused ? t("It waits for you to start it.") : t("In the queue: it starts when there is room for it.")), el("span", { class: "grow" }),
      s.waiting.paused ? button(t("Start"), () => post("startQueue"), { class: "small" }) : null,
      button(t("Take it out of the queue"), () => post("unqueue", { id: s.waiting.id }), { class: "secondary small" }))));
  }
  if (s.prompt) list.push(prompted(s));
  if (s.resume) list.push(keep("resume", 0, resumeCard));
  return list;
}

export const prompted = (s) => keep("prompt", s.prompt, () => (s.prompt.kind === "plan" ? planCard(s.prompt) : promptCard(s.prompt)));

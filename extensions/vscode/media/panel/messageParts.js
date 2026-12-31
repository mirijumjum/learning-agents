import { el } from "./dom.js";
import { t, tokensOf } from "./i18n.js";
import { duck } from "./icons.js";
import { time } from "./widgets.js";

/** Who wrote a message, when and what it used, above it. */
export const byline = (who, at, tokens, tag) => el("div", { class: "who" }, tag, el("span", { class: "name" }, who), at ? el("span", { class: "time", title: tokensOf(tokens) }, time(at)) : null);

export function assistant(e, ...body) {
  return el("div", { class: `msg assistant ${e.kind}`, "data-id": e.id },
    el("div", { class: "body" }, byline("Patogramer", e.time, e.tokens, duck(e.kind === "error" ? "trouble" : e.streaming ? "work" : "calm")), el("div", { class: "bubble" }, ...body)));
}

/** What the model looked at in the project by itself: the last thing while it works, then a list to open. */
export function lookedAt(e) {
  if (!e.looked || !e.looked.length) return null;
  if (e.streaming) return el("p", { class: "looked muted", role: "status" }, e.looked[e.looked.length - 1]);
  return el("details", { class: "looked" },
    el("summary", {}, t("What it looked at in the project ({0})", e.looked.length)),
    el("ul", {}, e.looked.map((what) => el("li", {}, what))));
}

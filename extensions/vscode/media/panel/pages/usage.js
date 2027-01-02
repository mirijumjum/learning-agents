import { post } from "../bridge.js";
import { button, el } from "../dom.js";
import { messages, numbers, share, t, tokensOf } from "../i18n.js";
import { keep } from "../pieces.js";
import { modeName } from "../widgets.js";

export function usagePage(s, p) {
  const ask = (change) => post("usage", { from: p.from, to: p.to, everybody: p.everybody, ...change });
  const date = (name, label) => el("label", {}, label, el("input", { type: "date", value: p[name], onchange: (e) => e.target.value && ask({ [name]: e.target.value }) }));
  const report = p.report;
  return [
    keep("usage filters", [p.from, p.to, p.manager, p.everybody], () => el("div", { class: "row filters" },
      date("from", t("From")), date("to", t("To")),
      p.manager ? el("label", {}, t("Whose"), el("select", { onchange: (e) => ask({ everybody: e.target.value === "all" }) },
        el("option", { value: "all", selected: p.everybody }, t("Everybody's")), el("option", { value: "own", selected: !p.everybody }, t("Mine")))) : null)),
    report && report.allowance ? keep("usage allowance", report.allowance, () => allowanceBar(report.allowance)) : null,
    report && p.manager && report.users ? keep("usage limits", [report.limit, report.limits], () => limitForm("", t("Limit of each person in a month"), report.limit, t("Whoever reaches it cannot use Patogramer until the first of the next month. You can give each person another one, below."))) : null,
    report ? keep("usage report", [report, s.modes, p.manager], () => el("div", {},
      el("p", { class: "total" }, el("strong", {}, tokensOf(report.tokens) || t("{0} tokens", 0)), " · ", messages(report.messages)),
      report.kinds.length ? kindBars(s, report) : el("p", { class: "muted" }, t("Nothing was used in these days.")),
      report.ratings ? ratingBars(s, report.ratings) : null,
      report.users && report.users.length ? el("section", {},
        el("div", { class: "row" }, el("h4", {}, t("Each person ({0})", report.users.length)), el("span", { class: "grow" }), button(t("Save as CSV"), () => post("saveUsage"), { class: "secondary small" })),
        el("ul", { class: "findings" }, report.users.map((u) => el("li", {}, el("details", {},
          el("summary", {}, el("span", { class: "person" }, el("strong", { title: u.user }, u.user), el("span", { class: "counts" }, tokensOf(u.tokens) || t("{0} tokens", 0))),
            el("div", { class: "muted small-text" }, [u.kinds.length ? t("Mostly {0} ({1})", modeName(s, u.kinds[0].kind), share(u.kinds[0].tokens, u.tokens)) : "", messages(u.messages), t("last on {0}", u.last)].filter(Boolean).join(" · "))),
          kindBars(s, u), p.manager ? personLimit(report, u.user) : null)))),
        p.manager ? otherLimits(report) : null) : null)) : null,
  ];
}

/** "+20 %" from one week to the next. */
export function trend(now, before) {
  const change = (now - before) / before;
  return t("{0} from the week before", numbers(change, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 }));
}

/** What is used of this month's limit. */
export function allowanceBar({ tokens, used }) {
  const part = Math.min(1, used / tokens);
  return el("section", { class: "allowance" }, el("p", {}, t("This month: {0} of {1} tokens", numbers(used), numbers(tokens))),
    el("span", { class: `track ${part >= 1 ? "over" : part >= 0.8 ? "high" : ""}`, role: "meter", "aria-label": t("Used of this month's limit"), "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(100 * part)) }, el("span", { class: "fill", style: `width:${Math.round(100 * part)}%` })));
}

/** Those who have a limit of their own. */
const ownLimit = (report, user) => (report.limits || []).find((l) => l.user.toLowerCase() === user.toLowerCase());

function personLimit(report, user) {
  const own = ownLimit(report, user);
  return el("div", {}, own && own.tokens ? allowanceBar(own) : null,
    limitForm(user, t("Their limit in a month"), own ? own.tokens : null, own ? (own.tokens ? "" : t("0: no limit for this person.")) : report.limit ? t("Now they have everybody's. Write 0 for no limit.") : t("Now they have no limit.")));
}

/** The people with a limit who used nothing in these days, and a way to limit anybody. */
function otherLimits(report) {
  const others = (report.limits || []).filter((l) => !report.users.some((u) => u.user.toLowerCase() === l.user.toLowerCase()));
  const name = el("input", { type: "email", placeholder: "ana@example.com", "aria-label": t("E-mail address") });
  const tokens = el("input", { type: "number", min: "0", step: "1000", "aria-label": t("Tokens a month") });
  return el("details", { class: "others" }, el("summary", {}, t("Limit somebody who is not in the list")),
    others.map((l) => el("div", {}, el("strong", {}, l.user), limitForm(l.user, t("Their limit in a month"), l.tokens, ""))),
    el("form", { class: "row limit", onsubmit: (e) => {
      e.preventDefault();
      if (name.value.trim() && tokens.value) post("setLimit", { user: name.value.trim(), tokens: Number(tokens.value) });
    } }, name, tokens, el("button", { type: "submit", class: "small" }, t("Save"))));
}

function limitForm(user, label, value, hint) {
  const input = el("input", { type: "number", min: "0", step: "1000", value: value === null || value === undefined ? "" : String(value), placeholder: t("No limit") });
  return el("form", { class: "limit", onsubmit: (e) => {
    e.preventDefault();
    post("setLimit", { user, tokens: input.value === "" ? null : Number(input.value) });
  } }, el("label", {}, label, el("span", { class: "row" }, input, el("button", { type: "submit", class: "small" }, t("Save")))),
  hint ? el("p", { class: "hint" }, hint) : null);
}

/** What the tokens were used for: a bar per kind of work. */
export const kindBars = (s, usage) => el("ul", { class: "kinds" }, usage.kinds.map((k) => el("li", { class: `mode-${k.kind}` },
  el("span", { class: "label" }, modeName(s, k.kind)),
  el("span", { class: "track", "aria-hidden": "true" }, el("span", { class: "fill", style: `width:${usage.tokens ? Math.round((100 * k.tokens) / usage.tokens) : 0}%` })),
  el("span", { class: "counts", title: messages(k.messages) }, `${share(k.tokens, usage.tokens)} · ${tokensOf(k.tokens) || t("{0} tokens", 0)}`))));

/** How the answers were rated, the kinds of work with the most bad ones first. */
export const ratingBars = (s, ratings) => el("section", {}, el("h4", {}, t("What people think of the answers")),
  ratings.length ? el("ul", { class: "kinds ratings" }, ratings.map((r) => el("li", { class: `mode-${r.kind}` },
    el("span", { class: "label" }, modeName(s, r.kind)),
    el("span", { class: "track", "aria-hidden": "true" }, el("span", { class: "fill", style: `width:${Math.round((100 * r.good) / (r.good + r.bad))}%` })),
    el("span", { class: "counts" }, t("{0} good · {1} bad", numbers(r.good), numbers(r.bad)))))) : el("p", { class: "muted" }, t("Nobody has rated any in these days.")),
  el("p", { class: "hint" }, t("Counted by kind of work, without names, questions or code.")));

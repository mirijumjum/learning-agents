import { post } from "../bridge.js";
import { button, el } from "../dom.js";
import { numbers, share, t } from "../i18n.js";
import { keep } from "../pieces.js";
import { modeName } from "../widgets.js";

/** How the server is doing since it started, for the managers: what fails, what is slow and who waits. */
export function statusPage(s, p) {
  const r = p.report;
  if (!r) return [];
  const figure = (value, label, hint) => el("li", { title: hint }, el("strong", {}, value), el("span", {}, label));
  const all = r.kinds.reduce((sum, k) => ({ ok: sum.ok + k.ok, failed: sum.failed + k.failed }), { ok: 0, failed: 0 });
  const seconds = (n) => (n >= 100 ? t("{0} min", numbers(n / 60, { maximumFractionDigits: 1 })) : t("{0} s", numbers(n, { maximumFractionDigits: n < 10 ? 1 : 0 })));
  const most = Math.max(1, ...r.hours.map((h) => h.ok + h.failed));
  const slowest = Math.max(0.001, ...r.kinds.map((k) => k.seconds));
  const hour = (iso) => new Date(iso).toLocaleTimeString(s.language || "en", { hour: "2-digit", minute: "2-digit" });
  const failed = (k) => (k.failed ? el("span", { class: "error" }, ` · ${t("{0} failed", numbers(k.failed))}`) : null);
  const requests = (k) => t("{0} request(s)", numbers(k.ok + k.failed));
  const what = (h) => `${hour(h.hour)}: ${requests(h)}${h.failed ? `, ${t("{0} failed", numbers(h.failed))}` : ""}`;
  return [keep("status", [r, s.modes], () => el("div", {},
    el("div", { class: "row" }, el("span", { class: "muted grow" }, t("Since {0}, when the server started.", new Date(r.since).toLocaleString(s.language || "en", { dateStyle: "medium", timeStyle: "short" }))),
      button(t("Read again"), () => post("page", { page: "status" }), { class: "secondary small" })),
    s.connection.demo ? el("p", { class: "hint" }, t("Demo mode: these numbers are invented.")) : null,
    el("ul", { class: "figures four" },
      figure(numbers(r.running), t("answering now")), figure(numbers(r.waiting), t("waiting their turn"), t("If there are often some, the server takes fewer requests at once than people need")),
      figure(numbers(r.jobs), t("full tasks waiting")), figure(share(all.failed, all.ok + all.failed), t("of the requests fail"))),
    el("section", {}, el("h4", {}, t("Requests of the last 24 hours")),
      el("div", { class: "hours", role: "list" }, r.hours.map((h) => el("span", { class: "hour", role: "listitem", title: what(h), "aria-label": what(h) },
        el("i", { class: "bad", style: `height:${(100 * h.failed) / most}%` }), el("i", { class: "good", style: `height:${(100 * h.ok) / most}%` })))),
      el("div", { class: "row axis", "aria-hidden": "true" }, el("span", {}, r.hours.length ? hour(r.hours[0].hour) : ""), el("span", { class: "grow" }), el("span", {}, t("now"))),
      el("div", { class: "row legend" }, el("span", { class: "good" }, t("well")), el("span", { class: "bad" }, t("failed")), el("span", { class: "grow" }), el("span", { class: "muted" }, t("at most {0} in an hour", numbers(most))))),
    el("section", {}, el("h4", {}, t("How long each thing takes")), r.kinds.length ? el("ul", { class: "kinds" }, r.kinds.map((k) => el("li", { class: `mode-${k.kind}` },
      el("span", { class: "label" }, modeName(s, k.kind)),
      el("span", { class: "track", "aria-hidden": "true" }, el("span", { class: "fill", style: `width:${Math.round((100 * k.seconds) / slowest)}%` })),
      el("span", { class: "counts", title: t("On average; {0} of them, waiting", seconds(k.waited)) }, `${seconds(k.seconds)} · ${numbers(k.ok + k.failed)}`, failed(k))))) : el("p", { class: "muted" }, t("Nobody has asked for anything yet."))),
    el("section", {}, el("h4", {}, t("The models")), r.models.length ? el("ul", { class: "findings" }, r.models.map((m) => el("li", {},
      el("strong", { class: "pre" }, m.model), el("div", { class: "muted small-text" }, `${requests(m)} · ${seconds(m.seconds)}`, failed(m)),
      m.reserve ? el("div", { class: "warning small-text" }, t("The reserve model answered {0} time(s) in its place.", numbers(m.reserve))) : null))) : el("p", { class: "muted" }, t("They have not been used yet."))),
    el("p", { class: "hint" }, t("Counted by kind of work, without names, questions or code."))))];
}

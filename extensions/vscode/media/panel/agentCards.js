import { post } from "./bridge.js";
import { button, el, link } from "./dom.js";
import { t } from "./i18n.js";
import { duck, icon } from "./icons.js";
import { inline, markdown } from "./markdown.js";
import { assistant, byline } from "./messageParts.js";
import { risks } from "./proposalEntry.js";
import { complaint, rating } from "./rating.js";
import { outputs } from "./state.js";
import { dots, fileName, head } from "./widgets.js";

/** The agent at work inside a chat (of before it had its own tab): all in one message. */
export function agentEntry(e) {
  return assistant(e, planList(e), agentLog(e), saidWhile(e), liveCommand(e), ...(e.report ? reportOf(e) : [e.text ? markdown(e.text, e) : null]), agentFoot(e));
}

export function planList(e) {
  const marks = { done: () => icon("check"), doing: () => dots(), pending: () => null };
  const names = { done: t("done"), doing: t("in progress"), pending: t("to do") };
  return e.plan.length ? el("ol", { class: "plan", "aria-label": t("Plan") }, e.plan.map((step) => el("li", { class: step.status },
    el("span", { class: "mark", title: names[step.status], role: "img", "aria-label": names[step.status] }, marks[step.status]()), el("span", {}, step.text)))) : null;
}

export const agentLog = (e) => (e.looked.length ? el("details", { class: "looked", open: outputs.get(e.id) || false, ontoggle: (event) => outputs.set(e.id, event.target.open) },
  el("summary", {}, e.streaming ? e.looked[e.looked.length - 1] : t("What it did ({0})", e.looked.length)),
  el("ul", {}, e.looked.map((what) => el("li", {}, what)))) : null);

/** What the developer said to the agent while it worked. */
export const saidWhile = (e) => (e.said && e.said.length ? el("ul", { class: "said", "aria-label": t("What you said while it worked") }, e.said.map((said) => {
  const state = said.read ? t("It has read it") : e.streaming ? t("It reads it before its next step") : t("It finished without reading it");
  return el("li", { class: said.read ? "s-ok" : "s-idle" }, el("span", {}, said.text), el("span", { class: "muted", title: state, role: "img", "aria-label": state }, icon(said.read ? "check" : e.streaming ? "clock" : "minus")));
})) : null);

export const liveCommand = (e) => (e.live ? el("div", { class: "live" }, el("code", {}, `$ ${e.live.command}`), liveOutput(e.live.output)) : null);

export const agentFoot = (e) => (e.streaming
  ? el("div", { class: "row" }, el("span", { class: "typing", role: "status", "aria-label": t("Working…") }, el("i"), el("i"), el("i")), el("span", { class: "grow" }),
    button(t("Stop"), () => post("cancel"), { class: "secondary danger small", title: t("Stop the agent. What it has done so far is shown for you to decide.") }))
  : e.text ? [el("div", { class: "row end" }, rating(e), link(t("Copy"), () => post("copy", { id: e.id }))), complaint(e)] : null);

/** The end of what a command is writing, scrolled to its last line. */
export function liveOutput(output) {
  if (!output) return null;
  const lines = output.split("\n").slice(-12);
  return el("pre", { class: "output" }, lines.join("\n"));
}

/** The agent stopped half way (a limit, an error, the editor closed): it can go on with all it knew. */
export const resumeCard = () => el("div", { class: "msg assistant resume" }, el("div", { class: "body" }, byline("Patogramer", "", 0, duck()), el("div", { class: "bubble" },
  el("p", {}, t("The agent stopped half way. It can go on with what it already knows.")),
  el("div", { class: "row" }, button(t("Continue"), () => post("resume"))))));

/** The plan of the agent, before it changes anything: a step per line, to correct them. */
export function planCard(p) {
  const steps = el("textarea", { class: "comment steps", "aria-label": t("The steps of the plan, one per line"), rows: String(Math.min(12, p.steps.length + 1)) });
  steps.value = p.steps.map((step, i) => `${i + 1}. ${step}`).join("\n");
  const comment = el("textarea", { class: "comment", rows: "1", "aria-label": t("What the other plan should be like"), placeholder: t("For another plan: what should be different?") });
  const [start, other] = p.options;
  return el("div", { class: "msg assistant prompt plan-prompt", role: "group", "aria-label": p.title }, el("div", { class: "body" }, byline("Patogramer", "", 0, duck()), el("div", { class: "bubble" },
    head("info", p.title),
    p.reason ? el("p", { class: "muted" }, p.reason) : null,
    steps,
    el("p", { class: "hint" }, t("You can change the steps. Nothing is touched until you say so.")),
    comment,
    el("div", { class: "row" },
      button(start.label, () => post("answer", { id: p.id, value: start.value, text: steps.value })),
      button(other.label, () => (comment.value.trim() ? post("answer", { id: p.id, value: other.value, text: comment.value }) : comment.focus()), { class: "secondary" }),
      button(t("Stop"), () => post("cancel"), { class: "secondary danger" })))));
}

/** The agent asks something and waits: permission for one thing, or a question. */
export function promptCard(p) {
  const comment = p.input ? el("textarea", { class: "comment", rows: "2", "aria-label": p.kind === "question" ? t("Your answer") : t("Why not, or what to do instead"), placeholder: p.kind === "question" ? t("Or write your answer…") : t("If not, say why or what to do instead (optional)") }) : null;
  const answer = (value) => post("answer", { id: p.id, value, text: comment ? comment.value : "" });
  return el("div", { class: `msg assistant prompt ${p.kind}`, role: "group", "aria-label": p.title }, el("div", { class: "body" }, byline("Patogramer", "", 0, duck()), el("div", { class: "bubble" },
    head(p.kind === "question" ? "ask" : "lock", p.title),
    p.reason ? el("p", { class: "muted" }, p.reason) : null,
    promptDetail(p),
    p.warning ? el("p", { class: "warning", role: "alert" }, p.warning) : null,
    comment,
    el("div", { class: "row" },
      p.options.map((o, i) => button(o.label, () => answer(o.value), { class: i && p.kind === "permission" ? "secondary" : "" })),
      p.kind === "question" ? button(t("Send"), () => (comment.value.trim() ? answer("") : comment.focus()), { class: "secondary" }) : null))));
}

/** The command or the change that is asked for, exactly. */
export const promptDetail = (p) => (p.detail ? el("pre", { class: "detail", tabindex: "0" }, p.diff
  ? p.detail.split("\n").map((line) => el("span", { class: /^(\+\+\+|---) /.test(line) ? "" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "" }, `${line}\n`))
  : p.detail) : null);

/** What the agent leaves, at a glance: what it changed and why, what was checked (by the extension, whatever the model says) and what to look at. */
export function reportOf(e) {
  const signs = { pass: ["check", t("passes")], fail: ["close", t("fails")], none: ["minus", t("not tried")] };
  const { checks, look, notes } = e.report;
  return [
    e.text ? markdown(e.text, e) : null,
    el("h4", {}, t("What was checked")),
    el("ul", { class: "checks" }, checks.map((c) => el("li", { class: c.state }, el("span", { class: "mark", role: "img", "aria-label": signs[c.state][1] }, icon(signs[c.state][0])), el("div", {}, inline(c.text, e))))),
    look.length || notes.length ? el("h4", {}, t("What you should look at")) : null,
    look.length || notes.length ? el("ul", { class: "look" }, look.map((f) => el("li", {}, el("span", { class: "file-name", title: f.path }, fileName(f.path)), el("span", { class: "muted" }, (risks()[f.reason] || ["", ""])[1]))), notes.map((note) => el("li", {}, note))) : null,
  ];
}

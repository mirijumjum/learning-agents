import { agentFoot, agentLog, liveCommand, planList, reportOf, resumeCard, saidWhile } from "./agentCards.js";
import { post } from "./bridge.js";
import { around, chatList, drawn, prompted } from "./conversation.js";
import { button, el, link } from "./dom.js";
import { t } from "./i18n.js";
import { markdown } from "./markdown.js";
import { entry } from "./messages.js";
import { keep } from "./pieces.js";
import { proposalFoot, proposedFiles } from "./proposalEntry.js";
import { render } from "./redraw.js";
import { openClips, outputs, ui } from "./state.js";
import { part, stepsBar } from "./tasks.js";
import { since } from "./widgets.js";

/** A task: what was asked, its plan, what it needs, what it is doing and the files it changed, each in its place. */
export function taskDetail(s) {
  const all = s.history;
  const start = all.reduce((found, e, i) => (e.role === "user" && e.mode === "agent" ? i : found), 0);
  const round = all.slice(start);
  const agent = round.find((e) => e.kind === "agent");
  if (!agent) return chatList(s); // it has not started
  const proposal = [...round].reverse().find((e) => e.kind === "proposal");
  const done = agent.plan.filter((step) => step.status === "done").length;
  const others = round.filter((e) => e !== agent && e !== proposal && e !== round[0]);
  const report = !agent.streaming && agent.report;
  const files = proposal ? keep("part files", [proposal, around(s, proposal), Boolean(report)], () => el("div", { "data-id": proposal.id }, part("files", t("Changed files ({0})", (proposal.live && s.proposal ? s.proposal.changes : proposal.files).length), "",
    proposal.summary && !report ? markdown(proposal.summary, proposal) : null, ...proposedFiles(s, proposal), proposalFoot(s, proposal)))) : null;
  const busy = s.busy && !agent.streaming && !(others.length && others[others.length - 1].streaming);
  return [
    start ? keep("earlier", [all.slice(0, start), s.busy, [...openClips], ui.editing, ui.openEarlier], () => el("details", { class: "earlier", open: ui.openEarlier, ontoggle: (event) => (ui.openEarlier = event.target.open) },
      el("summary", {}, t("Before ({0} messages)", start)), all.slice(0, start).map((e) => entry(s, e)))) : null,
    drawn(s, round[0]),
    report ? keep("part report", [agent.text, report, s.rates, agent.rating, agent.again], () => part("report", t("Summary"), "", ...reportOf(agent), agentFoot(agent))) : null,
    report ? files : null,
    agent.streaming ? keep("progress", [agent.plan, agent.time], () => el("div", { class: "progress-line" }, stepsBar(done, agent.plan.length), since(agent.time))) : null,
    s.prompt ? prompted(s) : null,
    agent.plan.length ? keep("part plan", agent.plan, () => part("plan", agent.plan.some((step) => step.status !== "pending") ? t("Plan ({0} of {1})", done, agent.plan.length) : t("Plan"), "", planList(agent))) : null,
    keep("part work", [{ ...agent, plan: 0, points: 0 }, s.rates], () => part("work", agent.streaming ? t("What it is doing") : t("What it did"), agent.streaming ? "working" : "",
      agentLog(agent), saidWhile(agent), liveCommand(agent), agent.text && !report ? markdown(agent.text, agent) : null, report ? null : agentFoot(agent))),
    report ? null : files,
    agent.points && agent.points.length ? keep("part points", [agent.points, Boolean(s.busy), ui.goingBack], () => pointsOf(s, agent)) : null,
    ...others.map((e) => drawn(s, e)),
    busy ? keep("busy", s.busy, () => el("p", { class: "muted", role: "status" }, s.busy, " ", link(t("Cancel"), () => post("cancel")))) : null,
    s.resume ? keep("resume", 0, resumeCard) : null,
  ];
}

/** The moments of a task it can go back to, to do something else from there. */
function pointsOf(s, e) {
  return el("details", { class: "points", open: Boolean(ui.goingBack && ui.goingBack.id === e.id) || outputs.get(`${e.id} points`), ontoggle: (event) => outputs.set(`${e.id} points`, event.target.open) },
    el("summary", {}, t("Go back to a step ({0})", e.points.length)),
    el("ol", {}, e.points.map((label, index) => {
      const chosen = ui.goingBack && ui.goingBack.id === e.id && ui.goingBack.index === index;
      const text = chosen ? el("textarea", { id: "go-back", class: "comment", rows: "2", "aria-label": t("What to do from here"), placeholder: t("What should it do instead, from here?") }) : null;
      const go = () => {
        if (!text.value.trim()) {
          text.focus();
          return;
        }
        post("goBack", { id: e.id, index, text: text.value });
        chooseStep(null);
      };
      return el("li", {}, el("div", { class: "change-head" }, el("span", { class: "grow" }, label),
        chosen ? null : button(t("Go back here"), () => chooseStep({ id: e.id, index }), { class: "secondary small", disabled: Boolean(s.busy) })),
      chosen ? el("div", {}, text, el("div", { class: "row end" }, button(t("Cancel"), () => chooseStep(null), { class: "secondary small" }), button(t("Go on from here"), go, { class: "small" }))) : null);
    })));
}

function chooseStep(step) {
  ui.goingBack = step;
  render();
  const box = step && document.getElementById("go-back");
  if (box) box.focus();
}

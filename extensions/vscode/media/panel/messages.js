import { agentEntry, liveOutput } from "./agentCards.js";
import { post } from "./bridge.js";
import { button, el, link } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { fileLink, markdown } from "./markdown.js";
import { assistant, byline, lookedAt } from "./messageParts.js";
import { proposalEntry } from "./proposalEntry.js";
import { complaint, rating } from "./rating.js";
import { render } from "./redraw.js";
import { openClips, outputs, ui } from "./state.js";
import { fileName, head, pill } from "./widgets.js";

function userEntry(s, e) {
  const mode = s.modes.find((m) => m.id === e.mode);
  const special = { check: t("Check"), commit: t("Commit"), pr: t("Pull request") }[e.mode];
  const label = mode ? mode.label : special;
  const files = e.files || [];
  const open = openClips.has(e.id);
  if (ui.editing && ui.editing.id === e.id) return editForm(s, e);
  return el("div", { class: `msg user mode-${e.mode}`, "data-id": e.id },
    byline(t("You"), e.time, 0, label ? el("span", { class: "mode-tag" }, icon(e.mode), label) : null),
    el("div", { class: "bubble" },
      el("div", { class: "text" }, e.text)),
    el("div", { class: "under" },
      mode && !e.fixed ? el("button", {
        type: "button",
        class: "clip",
        disabled: Boolean(s.busy),
        title: t("Edit and send again from here"),
        "aria-label": t("Edit and send again from here"),
        onclick: () => edit({ id: e.id, text: e.text === label ? "" : e.text }), // sent with no text: the chat shows the mode's name
      }, icon("edit")) : null,
      files.length ? el("button", {
        type: "button",
        class: "clip",
        "data-clip": e.id,
        "aria-expanded": open ? "true" : "false",
        "aria-label": t("Attached files: {0}", files.length),
        title: files.join("\n"),
        onclick: () => {
          if (!openClips.delete(e.id)) openClips.add(e.id);
          render();
          const again = document.querySelector(`[data-clip="${CSS.escape(e.id)}"]`);
          if (again) again.focus();
        },
      }, icon("clip"), String(files.length)) : null),
    files.length && open ? el("ul", { class: "attached" }, files.map((f) => el("li", {}, (e.links || []).includes(f) ? fileLink(e, f) : f))) : null);
}

/** Starts changing a sent message where it is, or stops. */
function edit(message) {
  const before = ui.editing;
  ui.editing = message;
  render();
  const target = message ? document.getElementById("edit-message") : document.querySelector(`[data-id="${CSS.escape(before.id)}"] .clip`);
  if (target) target.focus();
}

/** A sent message as a box: sending it again replaces it and all that came after. */
function editForm(s, e) {
  const text = el("textarea", { id: "edit-message", class: "comment", rows: String(Math.min(10, ui.editing.text.split("\n").length + 1)), "aria-label": t("The message, to change it"), oninput: () => (ui.editing.text = text.value) });
  const again = () => {
    post("resend", { id: e.id, text: text.value });
    ui.editing = null;
    render();
  };
  text.value = ui.editing.text;
  text.addEventListener("keydown", (event) => {
    if (event.key === "Escape") edit(null);
    else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      again();
    }
  });
  const last = s.history[s.history.length - 1];
  return el("div", { class: `msg user editing mode-${e.mode}`, "data-id": e.id }, byline(t("You"), e.time), el("div", { class: "bubble" }, text,
    last && last.id !== e.id ? el("p", { class: "hint" }, t("What came after it is deleted, and it starts again from here.")) : null,
    el("div", { class: "row end" }, button(t("Cancel"), () => edit(null), { class: "secondary small" }), button(t("Send again"), again, { class: "small" }))));
}

function answerEntry(s, e) {
  if (e.streaming) {
    return assistant(e, lookedAt(e), e.text ? markdown(e.text, e) : null, el("span", { class: "typing", role: "status", "aria-label": t("Writing…") }, el("i"), el("i"), el("i")),
      el("div", { class: "row end" }, link(t("Stop"), () => post("cancel"))));
  }
  return assistant(e, lookedAt(e), markdown(e.text, e), el("div", { class: "row end" },
    e.doable ? button(t("Do it in the file"), () => post("doIt", { id: e.id }), { class: "secondary small", disabled: Boolean(s.busy), title: t("Propose in the file the change this answer describes") }) : null,
    e.doable ? el("span", { class: "grow" }) : null,
    rating(e),
    link(t("Copy"), () => post("copy", { id: e.id }))), complaint(e));
}

function checkEntry(s, e) {
  if (e.streaming) {
    return assistant(e,
      head("tests", t("Check"), pill("run", "dots", t("working"))),
      el("p", {}, el("code", {}, e.command)),
      liveOutput(e.output),
      el("div", { class: "row" }, el("span", { class: "typing", role: "status", "aria-label": t("Working…") }, el("i"), el("i"), el("i")), el("span", { class: "grow" }), button(t("Stop"), () => post("cancel"), { class: "secondary danger small" })));
  }
  const passed = e.exitCode === 0;
  const lines = e.output ? e.output.split("\n").length : 0;
  return assistant(e,
    head("tests", t("Check"), passed ? pill("ok", "check", t("passes")) : pill("bad", "close", t("fails ({0})", e.exitCode))),
    el("p", {}, el("code", {}, e.command)),
    e.output ? el("details", { open: outputs.has(e.id) ? outputs.get(e.id) : !passed, ontoggle: (event) => outputs.set(e.id, event.target.open) }, el("summary", {}, t("Output ({0} lines)", lines)), el("pre", { class: "output" }, e.output)) : el("p", { class: "muted" }, t("No output.")),
    el("div", { class: "row" },
      passed ? null : button(t("Fix it"), () => post("fixCheck", { id: e.id }), { disabled: Boolean(s.busy), title: t("Ask for a fix with this output") }),
      button(t("Run again"), () => post("runCheck"), { class: "secondary small", disabled: Boolean(s.busy) })));
}

function reviewEntry(s, e) {
  const asked = e.asked || [];
  const left = e.findings.length - asked.length;
  const order = { error: 0, warning: 1, info: 2 };
  const findings = e.findings.map((f, index) => Object.assign({ index }, f)).sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3));
  return assistant(e,
    head("review", t("Review"), findings.length ? null : pill("ok", "check", t("No findings."))),
    el("p", { class: "muted" }, e.source),
    markdown(e.summary, e),
    findings.length
      ? el("ul", { class: "findings" }, findings.map((f) => el("li", { class: `finding ${f.severity}` },
        el("span", { class: `badge ${f.severity}` }, { error: t("error"), warning: t("warning"), info: t("note") }[f.severity] || f.severity),
        link(fileName(f.path, f.line), () => post("finding", { id: e.id, index: f.index }), { class: "file-name", title: `${f.path}:${f.line}` }),
        el("div", { class: "message" }, f.message),
        el("div", { class: "change-foot" }, asked.includes(f.index)
          ? el("span", { class: "muted" }, t("fix asked for"), " ", link(t("Ask again"), () => post("fixFindings", { id: e.id, index: f.index })))
          : button(t("Fix it"), () => post("fixFindings", { id: e.id, index: f.index }), { class: "secondary small", disabled: Boolean(s.busy), title: t("Ask for a change that fixes this") })))))
      : null,
    ui.state.rates ? [el("div", { class: "row end" }, rating(e)), complaint(e)] : null,
    left > 1 ? el("div", { class: "row" }, button(t("Fix all ({0})", left), () => post("fixFindings", { id: e.id }), { disabled: Boolean(s.busy), title: t("Ask for one change that fixes them all") })) : null);
}

/** The end of what went wrong or was cancelled: a button to send the message again. */
const retry = (s, e) => (e.retry ? button(t("Try again"), () => post("retry"), { class: "secondary small", disabled: Boolean(s.busy) }) : null);

export function entry(s, e) {
  if (e.role === "user") return userEntry(s, e);
  switch (e.kind) {
    case "answer": return answerEntry(s, e);
    case "agent": return agentEntry(e);
    case "proposal": return proposalEntry(s, e);
    case "review": return reviewEntry(s, e);
    case "check": return checkEntry(s, e);
    case "error": return assistant(e, el("p", { class: "with-icon s-bad", role: "alert" }, icon("alert"), el("span", {}, e.text)), retry(s, e));
    default: return el("div", { class: "note", "data-id": e.id }, el("span", {}, e.text), retry(s, e));
  }
}

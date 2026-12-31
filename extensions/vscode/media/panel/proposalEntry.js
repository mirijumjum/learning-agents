import { post } from "./bridge.js";
import { button, el, link } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { markdown } from "./markdown.js";
import { assistant, lookedAt } from "./messageParts.js";
import { complaint, rating } from "./rating.js";
import { render } from "./redraw.js";
import { openChanges, ui } from "./state.js";
import { fileName, head, pill } from "./widgets.js";

/** Puts back the files of a round, as they were before it. */
function undoLink(e) {
  return e.undo ? link(t("Undo this round"), () => post("undoRound", { id: e.id }), { class: "undo", title: t("Put the files of this round back as they were before it") }) : null;
}

export const proposalEntry = (s, e) => assistant(e, head("edit", t("Proposal"), proposalPill(s, e)), lookedAt(e), e.summary ? markdown(e.summary, e) : null, ...proposedFiles(s, e), proposalFoot(s, e));

/** Another look by the model, and whether the proposal was any good. */
export function proposalFoot(s, e) {
  const left = e.live && s.proposal && s.proposal.changes.some((c) => c.status === "pending");
  return left || ui.state.rates ? [el("div", { class: "row end" },
    left && !s.busy ? link(t("Let the model review it"), () => post("reviewProposal"), { title: t("The model looks for mistakes in these changes") }) : null, el("span", { class: "grow" }), rating(e)), complaint(e)] : null;
}

/** How much of the proposal is decided. */
function proposalPill(s, e) {
  if (!e.live || !s.proposal || !s.proposal.changes.length) return null;
  const pending = s.proposal.changes.filter((c) => c.status === "pending").length;
  return pending ? pill("warn", "clock", t("{0} to decide", pending)) : pill("ok", "check", t("decided"));
}

/** How large a file that is not text is. */
const sizeText = (bytes) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

/** Not text: it is opened and decided whole, not compared. */
const isWhole = ({ size }) => size !== undefined && size !== null;

const counts = ({ added, removed, size }) => isWhole({ size }) ? el("span", { class: "counts" }, sizeText(size)) : el("span", { class: "counts" }, added || !removed ? el("span", { class: "add" }, `+${added}`) : null, added && removed ? " " : null, removed ? el("span", { class: "del" }, `−${removed}`) : null);

/** A new file, one that changes or one that goes. */
function actionIcon(action) {
  const what = { create: t("new"), delete: t("delete"), modify: t("changed") }[action] || action;
  return el("span", { class: "action", role: "img", title: what, "aria-label": what }, icon({ create: "plus", delete: "bin" }[action] || "edit"));
}

/** How each change was the last time it was drawn, to show that it has just been decided. */
const looks = new Map();

/** The files of a proposal, with what can still be decided. */
export function proposedFiles(s, e) {
  const action = { create: t("new"), delete: t("delete") };
  if (!e.live || !s.proposal) {
    return [
      e.files.length
        ? el("ul", { class: "changes static" }, e.files.map((f) => el("li", { class: `is-${f.action}` },
          actionIcon(f.action), el("span", { class: "file-name", title: f.path }, fileName(f.path)),
          counts(f))))
        : el("p", { class: "muted" }, t("No changes.")),
      e.undo ? el("div", { class: "row" }, undoLink(e)) : null];
  }
  const status = { pending: "", applied: t("applied"), discarded: t("discarded"), failed: t("error") };
  const changes = s.proposal.changes;
  const pending = changes.filter((c) => c.status === "pending").length;
  const rows = changes.map((c) => {
    const inFile = c.blocks !== null && c.blocks !== undefined;
    const open = () => post(c.action === "delete" || s.proposalMode === "diff" ? "diff" : "showInFile", { id: c.id });
    const whole = isWhole(c);
    const more = openChanges.has(c.id) && !whole;
    const decide = (type, sign, label) => button(sign, () => post(type, { id: c.id }), { class: `verdict ${type}`, title: label, "aria-label": `${label}: ${c.path}` });
    const about = [action[c.action], c.path, c.error, inFile ? t("{0} change(s) to look at", c.blocks) : "", c.risk && c.risk.level === "low" ? risks()[c.risk.reason]?.[1] : ""].filter(Boolean).join("\n");
    const warn = [c.sensitive ? el("span", { class: "badge warn", title: t("CI, settings, dependencies or secrets: never accepted without you") }, t("sensitive")) : null, c.risk && c.risk.level === "high" ? riskBadge(c) : null].filter(Boolean);
    const decidedNow = c.status !== "pending" && looks.get(c.id) === "pending";
    looks.set(c.id, c.status);
    return el("li", { class: `change ${c.status} is-${c.action}${decidedNow ? " settled" : ""}` },
      el("div", { class: "change-head" }, actionIcon(c.action), link(fileName(c.path), open, { title: about }), counts(c),
        c.status !== "pending" ? (c.status === "applied" ? pill("ok", "check", status.applied) : c.status === "failed" ? pill("bad", "alert", status.failed) : pill("idle", "minus", status.discarded)) : el("span", { class: "verdicts" },
          decide("apply", icon("check"), c.action === "delete" ? t("Delete the file") : whole ? t("Keep this file") : t("Keep every change in this file")),
          decide("discard", icon("close"), whole ? t("Discard this file") : t("Discard every change in this file")),
          whole ? button(t("Open"), open, { class: "secondary small", title: t("Open it to look at it") }) : button(icon("more", "dots"), () => {
            if (!openChanges.delete(c.id)) openChanges.add(c.id);
            render();
            const again = document.querySelector(`[data-more="${CSS.escape(c.id)}"]`);
            if (again) again.focus();
          }, { class: "verdict more", "data-more": c.id, title: t("Other ways to see it"), "aria-label": `${t("Other ways to see it")}: ${c.path}`, "aria-expanded": more ? "true" : "false" }))),
      c.status === "pending" && warn.length ? el("div", { class: "change-foot" }, warn) : null,
      c.status === "pending" && !inFile && c.note ? el("p", { class: "hint why" }, c.note) : null,
      more && c.status === "pending" ? el("div", { class: "row end" },
        c.action === "delete" ? null : button(t("Show in file"), () => post("showInFile", { id: c.id }), { class: "secondary small", title: t("Show the change in the file, block by block") }),
        button(t("Before and after, side by side"), () => post("diff", { id: c.id }), { class: "secondary small" })) : null);
  });
  const decided = changes.length - pending;
  return [
    pending && changes.length > 1 ? el("p", { class: "muted" }, t("{0} of {1} files decided", decided, changes.length)) : null,
    changes.length ? el("ul", { class: "changes" }, rows) : el("p", { class: "muted" }, t("No changes.")),
    pending ? el("div", { class: "row" },
      button(t("Keep all ({0})", pending), () => post("applyAll"), { disabled: Boolean(s.busy) }),
      button(t("Discard all"), () => post("discardAll"), { class: "secondary danger" })) : null,
    pending ? el("p", { class: "hint" }, t("Write another message to refine it.")) : null,
    !pending && (e.undo || s.check) ? el("div", { class: "row" },
      s.check && changes.some((c) => c.status === "applied")
        ? button(t("Run the check ({0})", s.check), () => post("runCheck"), { class: "secondary small", disabled: Boolean(s.busy), title: t("Save the changed files and run the project's tests or build") })
        : null,
      undoLink(e)) : null];
}

/** Why to look at a change first, or that it needs little. */
function riskBadge({ risk, sensitive }) {
  const why = risk && risks()[risk.reason];
  return why && !sensitive ? el("span", { class: `badge risk ${risk.level}`, title: why[1] }, why[0]) : null;
}

/** Each reason to look at a change, in a word and in a sentence. */
export function risks() {
  return {
    security: [t("security"), t("Look at it well: it changes passwords, permissions or sign-in")],
    money: [t("money"), t("Look at it well: it changes prices or payments")],
    data: [t("data"), t("Look at it well: it changes the database or deletes data")],
    settings: [t("settings"), t("Look at it well: it changes settings, dependencies or how it is built")],
    commands: [t("runs things"), t("Look at it well: it runs commands or code")],
    deleted: [t("deletes a file"), t("Look at it well: the whole file goes")],
    docs: [t("docs"), t("Only documentation: it needs little review")],
    tests: [t("tests"), t("Only tests: it needs little review")],
    comments: [t("comments"), t("Only comments: it needs little review")],
  };
}

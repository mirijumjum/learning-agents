import { agentSettings } from "./agentSettings.js";
import { post } from "./bridge.js";
import { acceptChoice, CHANGE_MODES, modelChoice } from "./choices.js";
import { contextChips, contextLine, sizeMeter } from "./contextRow.js";
import { button, el } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { closeMention, findMention, mentionKey, mentionList } from "./mentions.js";
import { grow, setDraft, textarea } from "./messageBox.js";
import { keep, place } from "./pieces.js";
import { fitQuick, quickButtons } from "./quickActions.js";
import { ui } from "./state.js";

textarea.addEventListener("input", () => {
  setDraft(textarea.value);
  findMention(textarea);
});

textarea.addEventListener("keydown", (e) => {
  if (mentionKey(e)) {
    e.preventDefault();
  } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});

textarea.addEventListener("blur", () => {
  // Let a click on a suggestion arrive first.
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== textarea) closeMention();
  }, 150);
});

window.addEventListener("resize", () => {
  grow(textarea);
  fitQuick();
});

/** The message box and what it carries. It is made once, so a drag over it is not cut. */
const box = el("div", {
  class: "box",
  ondragover: (e) => {
    e.preventDefault();
    box.classList.add("drop");
  },
  ondragleave: () => box.classList.remove("drop"),
  ondrop: (e) => {
    e.preventDefault();
    box.classList.remove("drop");
    const uris = droppedUris(e.dataTransfer);
    if (uris.length) post("dropFiles", { uris });
  },
});
const footer = el("footer", { class: "composer" });

export function composer(s) {
  const mode = s.modes.find((m) => m.id === s.mode) || s.modes[0];
  const refining = Boolean(s.proposal && s.proposal.changes.some((c) => c.status === "pending") && (CHANGE_MODES.includes(s.mode) || (s.tab === "agent" && !s.listing)));
  const suggesting = Boolean(ui.mention && ui.mention.items.length);
  textarea.placeholder = s.listens ? t("Tell it something while it works…") : refining ? t("Write another instruction to refine the proposal…") : s.tab === "agent" && !s.listing ? t("What else should it do in this task?") : mode.placeholder;
  textarea.setAttribute("aria-label", t("Message (@ adds files, folders, changes or errors; / is a command of the team)"));
  textarea.setAttribute("aria-expanded", String(suggesting));
  if (suggesting) textarea.setAttribute("aria-activedescendant", `mention-${ui.mention.index}`);
  else textarea.removeAttribute("aria-activedescendant");

  const sends = s.mode !== "review";
  place(box, [
    sends ? keep("context line", [s.context.active, s.context.includeActive, s.context.files, s.failure, s.guide, s.explore, s.mode, s.tab, s.model, s.proposalMode, ui.contextOpen], () => contextLine(s)) : null,
    sends && ui.contextOpen ? keep("chips", [s.context.active, s.context.includeActive, s.context.files, s.related, s.failure, s.guide, s.explore, s.mode], () => contextChips(s)) : null,
    suggesting ? keep("mentions", [ui.mention.items, ui.mention.index], mentionList) : null,
    textarea,
    sends && ui.contextOpen && s.tab !== "agent" ? keep("choices", [s.proposalMode, s.model, Boolean(s.busy)], () => el("div", { class: "row choices" }, acceptChoice(s), modelChoice(s))) : null,
    sends && (ui.contextOpen || nearlyFull(s)) ? keep("meter", [s.context.size, s.related], () => sizeMeter(s) || el("span", { hidden: true })) : null,
    keep("bar", [s.modes, s.mode, s.tab, s.listing, s.proposalMode, s.model, Boolean(s.busy), s.listens, refining], () => bar(s, refining)),
  ]);
  place(footer, [
    s.error ? keep("error", s.error, () => el("p", { class: "error", role: "alert" }, s.error)) : null,
    keep("status", s.status, () => el("p", { class: "status", role: "status", "aria-live": "polite" }, s.status || "")),
    s.tab === "agent"
      ? s.mode === "agent" ? keep("agent settings", [s.agentPermissions, s.agentLevel, s.agentPlan, s.agentReview, s.agentTestFirst, s.agentHelpers, s.agentMixModels, s.agentModel, s.agentMaxTokens, s.model, s.agentEstimate, Boolean(s.busy), ui.tuning], () => agentSettings(s)) : null
      : keep("quick", [s.modes, Boolean(s.context.active && s.context.active.conflicts), Boolean(s.context.active || s.context.files.length), Boolean(s.history.length), Boolean(s.busy), ui.quickOpen], () => quickButtons(s)),
    box,
  ]);
  return footer;
}

const nearlyFull = ({ context: { size } }) => Boolean(size && size.files && size.chars / size.limit > 0.6);

/** The mode, who decides on its changes and the send button. */
function bar(s, refining) {
  const choices = s.modes.filter((m) => !m.agent && (!m.quick || m.id === s.mode));
  const label = t("Mode");
  const select = s.tab === "agent" ? null : el("div", { class: "segments", role: "group", "aria-label": label },
    choices.map((m) => button([icon(m.id), el("span", {}, m.label)], () => {
      post("mode", { mode: m.id });
      textarea.focus();
    }, { class: `segment mode-${m.id}`, "aria-pressed": m.id === s.mode ? "true" : "false", "aria-label": m.label, title: m.label, disabled: Boolean(s.busy) })));
  const actions = el("div", { class: "bar" }, select, s.mode === "review" ? modelChoice(s) : null, el("span", { class: "grow" }));
  if (s.busy) actions.append(button(icon("stop"), () => post("cancel"), { class: "send stop", title: t("Cancel"), "aria-label": t("Cancel") }));
  if (s.listens) actions.append(button(icon("send"), send, { class: "send", title: `${t("Tell it")} (Enter)`, "aria-label": t("Tell it") }));
  else if (!s.busy) actions.append(button(icon("send"), send, { class: "send", title: `${refining ? t("Refine") : t("Send")} (Enter)`, "aria-label": refining ? t("Refine") : t("Send") }));
  return actions;
}

/** Files dragged from the explorer, an editor tab or the system (paths or URIs, one per line). */
function droppedUris(data) {
  if (!data) return [];
  const resources = data.getData("ResourceURLs");
  if (resources) {
    try {
      return JSON.parse(resources).map(String);
    } catch (_) { /* not JSON */ }
  }
  const list = data.getData("application/vnd.code.uri-list") || data.getData("text/uri-list") || "";
  return list.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
}

function send() {
  if (!ui.state || (ui.state.busy && !ui.state.listens)) return;
  post(ui.state.listens ? "tell" : "send", { text: textarea.value });
  setDraft("");
}

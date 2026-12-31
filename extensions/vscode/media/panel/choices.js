import { post } from "./bridge.js";
import { el } from "./dom.js";
import { t } from "./i18n.js";

/** The modes that propose changes. */
export const CHANGE_MODES = ["edit", "tests", "fix", "refactor", "document"];

/** Who decides on the changes, in words. */
export const decides = (mode) => ({ review: t("I decide"), auto: t("Apply at once"), diff: t("Only the diff") })[mode] || "";

/** Who decides on the changes: you, block by block, or nobody (they are written at once). */
export function acceptChoice(s) {
  const titles = {
    review: t("The changes appear in the file in green, red and yellow, and you keep or discard each one"),
    auto: t("The changes are written into the files at once (Ctrl+Z undoes them). Sensitive files wait for you"),
    diff: t("The changes are only listed, to check their diff (setting devfactory.proposalMode)"),
  };
  const option = (value, label) => el("option", { value, selected: s.proposalMode === value, title: titles[value] }, label);
  return el("select", {
    class: "accept-choice",
    "aria-label": t("What to do with the changes"),
    title: titles[s.proposalMode],
    disabled: Boolean(s.busy),
    onchange: (e) => post("proposalMode", { value: e.target.value }),
  },
  option("review", decides("review")),
  option("auto", decides("auto")),
  s.proposalMode === "diff" ? option("diff", decides("diff")) : null);
}

/** Which model answers, if the server has two. */
export function modelChoice(s, setting = "model", chosen = s.model.chosen) {
  if (!s.model.available) return null;
  const names = s.connection.mode === "local" ? s.model.names : {}; // Palantir's are long identifiers
  const titles = {
    strong: [t("The powerful model: for difficult work. It takes longer"), names.strong],
    fast: [t("The fast model: for simple questions and changes"), names.fast],
  };
  const title = (id) => titles[id].filter(Boolean).join(" · ");
  return el("select", { class: "model-choice", "aria-label": t("Model that answers"), title: title(chosen), onchange: (e) => post("setting", { name: setting, value: e.target.value }) },
    el("option", { value: "strong", selected: chosen !== "fast", title: title("strong") }, t("Powerful")),
    el("option", { value: "fast", selected: chosen === "fast", title: title("fast") }, t("Fast")));
}

/** Whether the agent asks before each thing, or works on its own. */
export function permissionChoice(s) {
  const titles = {
    ask: t("It asks you before each change, command and external tool, and you decide on the result"),
    auto: t("It never asks. It works in a separate copy, refuses risky commands and writes the result if the check passes"),
  };
  return el("select", {
    class: `accept-choice ${s.agentPermissions === "auto" ? "unattended" : ""}`,
    "aria-label": t("Permissions of the agent"),
    title: titles[s.agentPermissions],
    disabled: Boolean(s.busy),
    onchange: (e) => {
      const value = e.target.value;
      e.target.value = s.agentPermissions; // until the extension says it has changed: it may ask first
      post("agentPermissions", { value });
    },
  },
  el("option", { value: "ask", selected: s.agentPermissions === "ask", title: titles.ask }, t("Ask permission")),
  el("option", { value: "auto", selected: s.agentPermissions === "auto", title: titles.auto }, t("Without asking")));
}

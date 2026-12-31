import { post } from "./bridge.js";
import { button, el } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { setDraft, textarea } from "./messageBox.js";
import { render } from "./redraw.js";
import { ui } from "./state.js";

/** What is asked for most, for the open file: a click, with or without something written. And the way to the agent. */
export function quickButtons(s) {
  const file = Boolean(s.context.active || s.context.files.length);
  const quick = (m) => {
    if (m.optional || ui.draft.trim()) {
      post("quick", { mode: m.id, text: ui.draft });
      setDraft("");
    } else {
      post("mode", { mode: m.id }); // it needs to know what is wrong
      textarea.focus();
    }
  };
  const all = file ? s.modes.filter((m) => m.quick) : [];
  const one = (m, className) => button([icon(m.id), m.label], () => {
    ui.quickOpen = false;
    quick(m);
    render();
  }, { class: `${className} mode-${m.id}`, "data-quick": m.id, disabled: Boolean(s.busy) });
  return el("div", { class: "quick-place" },
    el("div", { class: "quick", role: "group", "aria-label": t("Quick actions") },
      s.context.active && s.context.active.conflicts ? button([icon("alert"), t("Resolve the conflicts")], () => post("resolveConflicts"), { class: "quick-button urgent s-warn", disabled: Boolean(s.busy), title: t("Proposes how to join both sides of every conflict of this file, and says what each one wanted") }) : null,
      all.map((m) => one(m, "quick-button")),
      button(icon("more", "dots"), () => {
        ui.quickOpen = !ui.quickOpen;
        render();
        document.querySelector(ui.quickOpen ? ".quick-menu button:not([hidden])" : ".quick-more")?.focus();
      }, { class: "quick-button quick-more", hidden: true, title: t("More…"), "aria-label": t("More…"), "aria-expanded": ui.quickOpen ? "true" : "false" }),
      el("span", { class: "grow" }),
      button([icon("agent"), t("Agent"), icon("next")], () => {
        post("toAgent", { text: ui.draft });
        setDraft("");
      }, { class: "quick-button to-agent mode-agent", disabled: Boolean(s.busy), title: s.history.length ? t("The agent does what you have written, or what you have talked about here, and knows the whole chat") : t("The agent does the whole task on its own, in a copy of your project") })),
    ui.quickOpen ? el("div", { class: "menu quick-menu pop", onkeydown: (e) => {
      if (e.key !== "Escape") return;
      ui.quickOpen = false;
      render();
      document.querySelector(".quick-more").focus();
    } }, all.map((m) => one(m, "quick-item"))) : null);
}

export function fitQuick() {
  const row = document.querySelector(".quick");
  if (!row || !row.clientWidth) return;
  const all = [...row.querySelectorAll("[data-quick]")];
  const more = row.querySelector(".quick-more");
  const over = () => row.scrollWidth > row.clientWidth;
  for (const one of all) one.hidden = false;
  more.hidden = true;
  for (let i = all.length - 1; i >= 0 && over(); i--) {
    more.hidden = false;
    all[i].hidden = true;
  }
  const menu = document.querySelector(".quick-menu");
  if (menu) menu.hidden = more.hidden; // there is room for all of them now
  for (const item of document.querySelectorAll(".quick-menu [data-quick]")) item.hidden = !all.some((one) => one.hidden && one.dataset.quick === item.dataset.quick);
}

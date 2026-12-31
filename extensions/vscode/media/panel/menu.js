import { post } from "./bridge.js";
import { button, el } from "./dom.js";
import { share, t } from "./i18n.js";
import { icon } from "./icons.js";
import { render } from "./redraw.js";
import { ui } from "./state.js";
import { badModel, isOff, modelsOf } from "./widgets.js";

/** It has just been opened: it comes in, and only then. */
let menuOpening = false;

/** The menu, with a dot that says how the connection is: green if the server answers, red if not. */
export function menuButton(s) {
  const c = s.connection;
  const how = c.demo ? t("Demo mode: no server or model. The answers and changes are examples.") : isOff(c) ? t("Not connected to {0}", c.server) : badModel(c) || (c.user ? t("Connected as {0}", c.user) : t("Not connected or not signed in"));
  const label = `${t("Menu")}. ${how}`;
  return el("button", { type: "button", id: "menu-button", class: "menu-button", onclick: () => toggleMenu(!ui.menuOpen), title: label, "aria-label": label, "aria-expanded": ui.menuOpen ? "true" : "false" },
    el("span", { class: `dot ${c.demo ? "demo" : isOff(c) ? "off" : c.user && !badModel(c) ? "on" : "warn"}` }), c.demo ? t("Demo") : null, icon("more", "dots"));
}

function toggleMenu(open) {
  ui.menuOpen = open;
  menuOpening = open;
  ui.menuMore = false;
  render();
  const target = document.getElementById(open ? "menu" : "menu-button");
  if (target) (open ? target.querySelector("button") : target).focus();
}

/** A click anywhere else, or in the editor, closes the menu and leaves the focus where it went. */
function closeMenu() {
  if (!ui.menuOpen && !ui.quickOpen) return;
  ui.menuOpen = false;
  ui.quickOpen = false;
  render();
}
document.addEventListener("click", (e) => e.target.closest("#menu, #menu-button, .quick-menu, .quick-more") || closeMenu());
window.addEventListener("blur", closeMenu);

/** What is used every day; the rest, in groups, under "More…". It floats over the chat. */
export function menu(s) {
  const c = s.connection;
  const does = (sign, label, type, extra) => el("li", {}, button([icon(sign), label], () => {
    ui.menuOpen = false;
    post(type, extra);
    render();
  }));
  const item = (sign, page, label) => does(sign, label, "page", { page });
  const group = (id, title, ...items) => (items.some(Boolean) ? el("section", { "aria-labelledby": `menu-${id}` }, el("h3", { id: `menu-${id}` }, title), el("ul", {}, items)) : null);
  const more = () => {
    ui.menuMore = !ui.menuMore;
    render();
    document.getElementById("menu-more").focus();
  };
  const about = c.demo ? t("The answers and changes are examples.") : [modelsOf(c.mode), c.model, c.server].filter(Boolean).join(" · ");
  const spent = c.allowance ? t("{0} of this month's tokens used", share(c.allowance.used, c.allowance.tokens)) : "";
  const pop = menuOpening ? " pop" : "";
  menuOpening = false;
  return el("div", { class: "menu-place" }, el("div", { id: "menu", class: `menu${pop}`, onkeydown: (e) => e.key === "Escape" && toggleMenu(false) },
    c.user || c.demo ? el("button", { type: "button", class: "account", onclick: () => {
      ui.menuOpen = false;
      post("page", { page: "connection" });
      render();
    }, title: [c.user, about, spent].filter(Boolean).join("\n") },
      el("strong", {}, c.demo ? t("Demo mode") : c.user), " ", el("span", { class: "muted" }, about)) : null,
    el("ul", {},
      does("review", t("Review my changes (Git)"), "quick", { mode: "review", text: "" }),
      does("commit", t("Write the commit message"), "commitMessage"),
      s.check ? does("tests", t("Run the project check (tests or build)"), "runCheck") : null,
      does("tune", t("All the settings"), "settings"),
      el("li", {}, button([icon("more"), el("span", { class: "grow" }, t("More…")), icon("down", ui.menuMore ? "caret up" : "caret")], more, { id: "menu-more", class: "more", "aria-expanded": ui.menuMore ? "true" : "false" }))),
    ui.menuMore ? [
      group("project", t("Project"),
        does("commit", t("Write the pull request description"), "prDescription"),
        does("learn", t("Read the whole repository (project guide)…"), "learnProject"),
        does("document", t("Open the project notes"), "projectNotes")),
      group("team", t("Team and server"),
        s.pages.team ? item("document", "team", t("Rules and commands of the team")) : null,
        s.pages.usage ? item("chart", "usage", c.manager ? t("Token usage of the team") : t("My token usage")) : null,
        s.pages.summary ? item("clock", "summary", t("Summary of the week")) : null,
        s.pages.status ? item("pulse", "status", t("How the server is doing")) : null,
        item("server", "connection", t("Connection and model")),
        c.demo ? null : does("pulse", t("Check the connection"), "diagnose")),
      group("conversations", t("Conversations"),
        s.history.length ? does("save", t("Export the conversation to Markdown"), "exportConversation") : null,
        s.history.length || (s.thread && s.thread.count > 1) ? does("bin", t("Delete every conversation"), "clearHistory") : null),
      group("settings", t("Settings"),
        s.completions.available ? item("edit", "suggestions", t("Suggestions while typing")) : null,
        does("lock", t("Forget what the agent may do in this project"), "forgetPermissions"),
        does("play", c.demo ? t("Leave demo mode") : t("Try demo mode"), "demo", { value: !c.demo }),
        c.signIn && c.user ? does("exit", t("Sign out"), "signOut") : null),
    ] : null));
}

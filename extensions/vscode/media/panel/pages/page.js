import { post } from "../bridge.js";
import { button, el } from "../dom.js";
import { t } from "../i18n.js";
import { icon } from "../icons.js";
import { connectionPage, diagnosisPage } from "./connection.js";
import { pageBox } from "./pageBox.js";
import { statusPage } from "./status.js";
import { suggestionsPage } from "./suggestions.js";
import { summaryPage } from "./summary.js";
import { teamPage } from "./team.js";
import { usagePage } from "./usage.js";
import { keep, place } from "../pieces.js";
import { ui } from "../state.js";

/** Every page: its title and what it shows. */
const PAGES = {
  suggestions: { title: () => t("Suggestions while typing"), show: suggestionsPage },
  team: { title: () => t("Rules and commands of the team"), show: teamPage, demo: () => t("Demo mode: what you add here is forgotten when you close the editor.") },
  usage: { title: (p) => (p.everybody ? t("Token usage of the team") : t("My token usage")), show: usagePage, demo: () => t("Demo mode: these people and numbers are invented.") },
  summary: { title: () => t("Summary of the week"), show: summaryPage, demo: () => t("Demo mode: these people and numbers are invented.") },
  status: { title: () => t("How the server is doing"), show: statusPage },
  diagnosis: { title: () => t("Check the connection"), show: (_, p) => diagnosisPage(p) },
  connection: { title: () => t("Connection and model"), show: connectionPage },
};

export function page(s) {
  const p = s.page;
  const { title, show, demo } = PAGES[p.id] || PAGES.usage;
  place(pageBox, [
    keep("page head", [p.id, title(p)], () => pageHead(title(p))),
    s.connection.demo && demo ? keep("page demo", p.id, () => el("p", { class: "hint" }, demo())) : null,
    p.error ? keep("page error", p.error, () => el("p", { class: "error", role: "alert" }, p.error)) : null,
    ...show(s, p),
    p.loading ? keep("page loading", 0, () => el("p", { class: "muted", role: "status" }, t("Loading…"))) : null,
  ]);
  return pageBox;
}

function pageHead(title) {
  const back = () => {
    ui.writing = null;
    post("page", { page: "" });
  };
  return el("div", { class: "row page-head" }, button(icon("back"), back, { class: "icon", title: t("Back"), "aria-label": t("Back") }), el("h2", {}, title));
}

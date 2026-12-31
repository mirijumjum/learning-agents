import { post } from "../bridge.js";
import { button, el } from "../dom.js";
import { t } from "../i18n.js";
import { icon } from "../icons.js";
import { pageBox } from "./pageBox.js";
import { keep } from "../pieces.js";
import { render } from "../redraw.js";
import { ui } from "../state.js";
import { modeName } from "../widgets.js";

export function teamPage(s, p) {
  const section = (kind, title, hint, add) => {
    const items = p.items.filter((i) => i.kind === kind);
    return keep(`team ${kind}`, [items, s.modes], () => el("section", {},
      el("h4", {}, title),
      el("p", { class: "hint" }, hint),
      items.length ? el("ul", { class: "findings" }, items.map((i) => el("li", {},
        el("div", { class: "change-head" },
          el("strong", {}, kind === "command" ? `/${i.name}` : i.name),
          i.mode ? el("span", { class: "badge" }, modeName(s, i.mode)) : null,
          i.project ? el("span", { class: "badge", title: t("Only for this project") }, i.project) : null,
          el("span", { class: "grow" }),
          i.editable ? button(icon("edit"), () => write({ ...i, here: Boolean(i.project), isNew: false }), { class: "clip", title: t("Change {0}", i.name), "aria-label": t("Change {0}", i.name) }) : null,
          i.editable ? button(icon("bin"), () => post("deleteTeam", { kind, name: i.name }), { class: "clip", title: t("Delete {0}", i.name), "aria-label": t("Delete {0}", i.name) }) : null),
        el("div", { class: "message pre" }, i.text),
        el("div", { class: "muted small-text" }, i.author)))) : null,
      button(add, () => write({ kind, name: "", text: "", mode: "agent", here: false, isNew: true }), { class: "secondary small" })));
  };
  if (ui.writing) return [keep("team form", [ui.writing, p.project, s.modes], () => teamForm(s, p))];
  return [
    section("rule", t("Rules"), t("Every answer follows them, for everybody. For example: “errors are always logged with our logger”."), t("Add a rule")),
    section("command", t("Commands"), t("Messages you use often. Write / in the message box to use one."), t("Add a command")),
  ];
}

function write(item) {
  ui.writing = item;
  render();
  const first = pageBox.querySelector(item && item.isNew ? "input" : "textarea");
  if (first) first.focus();
}

/** A rule or a command being written. It is not drawn again while it is, so nothing typed is lost. */
function teamForm(s, p) {
  const item = ui.writing;
  const command = item.kind === "command";
  const name = el("input", { type: "text", value: item.name, maxlength: "40", disabled: !item.isNew, placeholder: command ? t("new-endpoint") : t("error-handling") });
  const text = el("textarea", { class: "comment", rows: "6", maxlength: "8000", placeholder: command ? t("Add an endpoint for {input}, with its validation and its tests.") : t("What everybody's code should do, in a few words.") });
  text.value = item.text;
  const mode = command ? el("select", {}, s.modes.filter((m) => m.id !== "review").map((m) => el("option", { value: m.id, selected: m.id === item.mode }, m.label))) : null;
  const project = item.project || p.project;
  const here = el("input", { type: "checkbox", checked: item.here, disabled: !project });
  return el("form", {
    class: "team-form",
    onsubmit: (e) => {
      e.preventDefault();
      post("saveTeam", { kind: item.kind, name: name.value, text: text.value, mode: mode ? mode.value : "", here: here.checked, isNew: item.isNew });
    },
  },
  el("label", {}, t("Name"), name),
  mode ? el("label", {}, t("Mode"), mode) : null,
  el("label", {}, command ? t("Message") : t("Rule"), text),
  command ? el("p", { class: "hint" }, t("{input} is replaced by what is written after the command's name.")) : null,
  el("label", { class: "check" }, here, project ? t("Only for the project {0}", project) : t("Only for the project that is open")),
  el("div", { class: "row" }, el("button", { type: "submit" }, t("Save for the team")), button(t("Cancel"), () => write(null), { class: "secondary" })));
}

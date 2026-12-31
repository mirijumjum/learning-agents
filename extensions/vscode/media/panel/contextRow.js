import { post } from "./bridge.js";
import { CHANGE_MODES, decides } from "./choices.js";
import { button, el } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { render } from "./redraw.js";
import { remember, ui } from "./state.js";
import { plain, toggleChip } from "./widgets.js";

/** What goes with the message, and who answers and decides, in one line. Pressing it shows everything. */
export function contextLine(s) {
  const ctx = s.context;
  const active = ctx.active && ctx.includeActive ? ctx.active : null;
  const others = ctx.files.filter((f) => !f.other && !(active && f.path === active.path));
  const count = others.length + (active ? 1 : 0);
  const secret = others.some((f) => f.secret);
  const files = !count ? t("No file") : count > 1 ? t("{0} files", count) : active ? plain(active.path) + (active.selection ? ` :${active.selection}` : "") : plain(others[0].path);
  const project = (s.guide.exists && s.guide.include) || (s.explore.available && (s.explore.on || s.mode === "agent"));
  const chat = s.tab !== "agent";
  const toggle = () => {
    ui.contextOpen = !ui.contextOpen;
    remember();
    render();
    document.getElementById("context-line").focus();
  };
  return el("div", { class: "context-line" },
    el("button", { type: "button", id: "context-line", class: "context-toggle", onclick: toggle, "aria-expanded": ui.contextOpen ? "true" : "false", title: t("What goes with your message, who decides on the changes and which model answers") },
      icon("clip"),
      el("span", { class: "label" }, project ? t("{0} + project", files) : files,
        s.failure && s.failure.include ? el("span", { class: "warning" }, ` · ${t("failed: {0}", s.failure.command)}`) : null,
        chat && CHANGE_MODES.includes(s.mode) ? el("span", { class: s.proposalMode === "auto" ? "warning" : "" }, ` · ${decides(s.proposalMode)}`) : null,
        chat && s.model.available && s.model.chosen === "fast" ? ` · ${t("fast model")}` : null), icon("down", ui.contextOpen ? "caret up" : "caret")),
    secret ? el("span", { class: "warning", role: "img", title: t("May hold secrets: you will be asked before it is sent"), "aria-label": t("May hold secrets: you will be asked before it is sent") }, icon("lock")) : null,
    button(icon("plus"), () => post("pickFiles"), { class: "chip add", title: t("Add files (several at once)"), "aria-label": t("Add files (several at once)") }));
}

/** What goes with the message: the open file, the ones added, the related ones and the last failed command. */
export const contextChips = (s) => el("div", { class: "context" }, activeChip(s.context), fileChips(s.context), extraChips(s));

function activeChip({ active, includeActive }) {
  if (!active) return null;
  return el("button", {
    type: "button",
    class: `chip file active ${includeActive ? "on" : "off"}`,
    "aria-pressed": includeActive ? "true" : "false",
    "aria-label": t("Send the open file: {0}", active.path),
    title: includeActive ? t("The open file goes with your message (click to leave it out)") : t("The open file is left out (click to send it)"),
    onclick: () => post("includeActive", { value: !includeActive }),
  }, icon(includeActive ? "check" : "plus"), plain(active.path), active.selection ? ` :${active.selection}` : "");
}

const fileChips = ({ active, includeActive, files }) => files.filter((f) => !(active && includeActive && f.path === active.path)).map((f) => {
  const about = f.other ? t("In another repository than the open file: it is not sent") : f.secret ? t("May hold secrets: you will be asked before it is sent") : "";
  return el("span", { class: `chip file${f.secret ? " secret" : ""}${f.other ? " other" : ""}`, role: "group", "aria-label": about ? `${f.path}, ${about}` : f.path, title: about ? `${f.path} — ${about}` : f.path },
    plain(f.path),
    button(icon("close"), () => post("removeFile", { path: f.path }), { class: "x", title: t("Remove {0}", f.path), "aria-label": t("Remove {0}", f.path) }));
});

/** What Patogramer adds by itself, if the developer lets it. */
function extraChips({ context, related, explore, mode, guide, failure }) {
  return [
    context.active ? toggleChip(related, t("related files"),
      related ? t("Also sends the files the code near the cursor uses (click to stop)") : t("Only the files above are sent (click to add the related ones)"),
      () => post("includeRelated", { value: !related })) : null,
    explore.available && mode !== "agent" ? toggleChip(explore.on, t("explore the project"), // the agent always does
      explore.on
        ? t("Patogramer can search and read the project by itself, never files that may hold secrets (click to allow only what you send)")
        : t("Patogramer only sees what you send (click to let it search and read the project)"),
      () => post("explore", { value: !explore.on })) : null,
    guide.exists ? toggleChip(guide.include, t("project guide"),
      guide.include ? t("What Patogramer knows about the whole project goes with your message (guide of {0}; click to leave it out)", guide.updated) : t("The project guide is left out (click to send it)"),
      () => post("includeGuide", { value: !guide.include })) : null,
    failure ? toggleChip(failure.include, t("failed: {0}", shorten(failure.command)),
      failure.include ? t("The output of “{0}” goes with your message (click to leave it out)", failure.command) : t("Click to send the output of “{0}”", failure.command),
      () => post("includeTerminal", { value: !failure.include }), "failure") : null,
  ];
}

const shorten = (command) => (command.length > 28 ? `${command.slice(0, 27)}…` : command);

/** How much the message would send: characters, about how many tokens, and the limit. */
export function sizeMeter(s) {
  const size = s.context && s.context.size;
  if (!size || !size.files) return null;
  const number = new Intl.NumberFormat(s.language || "en");
  const share = size.chars / size.limit;
  const level = share > 1 ? "over" : share > 0.6 ? "high" : "ok";
  const text = share > 1
    ? t("Too much context: {0} of {1} characters. Remove a file.", number.format(size.chars), number.format(size.limit))
    : t("≈ {0} tokens · {1} of {2} characters", number.format(Math.ceil(size.chars / 4)), number.format(size.chars), number.format(size.limit));
  return el("div", { class: `meter ${level}`, title: s.related ? t("Related files are added when you send, if they fit.") : "" },
    el("span", {
      class: "track",
      role: "meter",
      "aria-label": t("Context size"),
      "aria-valuemin": 0,
      "aria-valuemax": size.limit,
      "aria-valuenow": Math.min(size.chars, size.limit),
      "aria-valuetext": text,
    }, el("span", { class: "fill", style: `width:${Math.min(100, Math.round(share * 100))}%` })),
    el("span", { class: "label" }, text));
}

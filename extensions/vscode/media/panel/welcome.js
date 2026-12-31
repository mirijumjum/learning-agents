import { post } from "./bridge.js";
import { button, el, link } from "./dom.js";
import { t } from "./i18n.js";
import { duck, icon } from "./icons.js";
import { badModel, isOff, plain } from "./widgets.js";

/** The first three steps, until they are done or skipped. The next one has its buttons. */
export function firstSteps(s) {
  const { connected, asked, kept } = s.firstSteps;
  const file = s.context.active && s.context.active.path;
  const starter = (action, label) => (file
    ? button(label, () => post("starter", { action }), { class: "small", disabled: Boolean(s.busy) })
    : el("span", { class: "hint" }, t("Open a file of your project first.")));
  const steps = [
    [connected, t("Connect"), t("To your team's server, or to the demo: it needs nothing."), () => (s.connection.signIn ? [button(t("Sign in with your company account"), () => post("signIn"), { class: "small" })] : [
      button(t("Connect"), () => post("connect"), { class: "small" }),
      button(t("Server…"), () => post("page", { page: "connection" }), { class: "secondary small" }),
      button(t("Try demo mode"), () => post("demo", { value: true }), { class: "secondary small" })])],
    [asked, t("Ask something"), t("About the open file, or anything of your project. Write it below, or try this:"), () => [starter("explain", t("Explain this file"))]],
    [kept, t("Keep a change"), t("Patogramer proposes it in the file, in colors. Nothing stays until you press Keep."), () => [starter("document", t("Document this file"))]],
  ];
  const next = steps.findIndex(([done]) => !done);
  return el("section", { class: "first-steps", "aria-label": t("First steps") },
    el("div", { class: "row" }, el("h3", {}, t("First steps")), el("span", { class: "grow" }), link(t("Skip"), () => post("skipFirstSteps"))),
    el("ol", {}, steps.map(([done, title, hint, actions], i) => el("li", { class: done ? "done" : i === next ? "next" : "" }, el("span", { class: "number", "aria-hidden": "true" }, done ? icon("check") : String(i + 1)),
      el("strong", {}, title, done ? el("span", { class: "sr-only" }, ` (${t("done")})`) : null),
      i === next ? el("p", { class: "hint" }, hint) : null,
      i === next ? el("div", { class: "row" }, actions()) : null))));
}

/** A command of the terminal, or the build, has just failed. */
export function failureHelp(s) {
  return el("aside", { class: "failure-help", "aria-label": t("Something failed") },
    icon("alert"), el("span", { class: "label", title: s.failure.command }, t("{0} failed.", s.failure.command)),
    el("div", { class: "row" },
      button(t("Explain it"), () => post("explainFailure"), { class: "small" }),
      button(t("Fix it"), () => post("fixFailure"), { class: "secondary small" }),
      button(icon("close"), () => post("dismissFailure"), { class: "icon", title: t("Dismiss"), "aria-label": t("Dismiss") })));
}

/** Something the developer always corrects: maybe a rule of the project. */
export function lessonOffer({ from, to, times }) {
  return el("aside", { class: "failure-help lesson", "aria-label": t("Something you always correct") },
    icon("info"), el("span", { class: "label" }, t("You have changed {0} to {1} {2} times. Should I always write it like that?", `“${from}”`, `“${to}”`, times)),
    el("div", { class: "row" },
      button(t("Yes, in this project"), () => post("lesson", { value: true }), { class: "small", title: t("It is written in the notes of the project (.patogramer/notes.md), that go with every message") }),
      button(t("No"), () => post("lesson", { value: false }), { class: "secondary small" })));
}

export function welcome(s) {
  const file = s.context.active && s.context.active.path;
  const start = (action, label, hint, needsFile) => el("button", {
    type: "button",
    class: `starter mode-${{ explain: "ask" }[action] || action}`,
    disabled: needsFile && !file,
    onclick: () => post("starter", { action }),
  }, el("span", { class: "tile" }, icon({ explain: "ask" }[action] || action)), el("span", { class: "words" }, el("strong", {}, label), el("span", {}, needsFile && !file ? t("Open a file first") : hint)));
  const pending = s.firstSteps ? [] : halfWay(s);
  return el("div", { class: "welcome" },
    duck(isOff(s.connection) || badModel(s.connection) ? "trouble" : "calm", "big"),
    el("h2", {}, t("Hi! What are we doing?")),
    s.firstSteps ? firstSteps(s) : [pending.length ? el("section", {}, el("h3", {}, t("You have this half way")), el("div", { class: "starters now" }, pending)) : null,
      el("div", { class: "starters" },
        start("explain", t("Explain this file"), file ? plain(file) : "", true),
        start("tests", t("Generate tests"), file ? plain(file) : "", true),
        s.moment ? null : start("review", t("Review my changes"), t("What you have not committed yet"), false),
        learnStarter(s))],
    el("p", { class: "hint" }, t("Or write below what you want. Changes appear in the file, in colors, and you decide.")),
    s.connection.connected || s.firstSteps ? null : el("p", { class: "hint" }, t("Without a server, try demo mode.")));
}

/** What is half way in the project, the most urgent first: something that failed, conflicts and changes without a commit. */
function halfWay(s) {
  const { conflicts, changes } = s.moment || { conflicts: 0, changes: 0 };
  const offer = (mode, label, hint, type, extra) => el("button", { type: "button", class: `starter mode-${mode}`, disabled: Boolean(s.busy), onclick: () => post(type, extra) }, el("span", { class: "tile" }, icon(mode)), el("span", { class: "words" }, el("strong", {}, label), el("span", {}, hint)));
  return [
    s.failure ? offer("fix", t("Fix what has failed"), s.failure.command, "fixFailure") : null,
    conflicts ? offer("fix", t("Resolve the conflicts"), t("In {0} file(s)", conflicts), "resolveConflicts") : null,
    changes ? offer("review", t("Review my changes"), t("{0} file(s) without a commit", changes), "starter", { action: "review" }) : null,
    changes && !conflicts ? offer("commit", t("Write the commit message"), t("From what has changed"), "commitMessage") : null,
  ].filter(Boolean);
}

/** Reading the whole repository: it says how long it takes before starting. */
function learnStarter(s) {
  const g = s.guide;
  const hint = g.reading ? t("Reading it now…") : g.exists ? t("Written on {0}. Only what changed is read", g.updated) : t("It says first how long it takes and the tokens it uses");
  return el("button", { type: "button", class: "starter mode-learn", disabled: g.reading, onclick: () => post("learnProject") },
    el("span", { class: "tile" }, icon("learn")), el("span", { class: "words" }, el("strong", {}, g.exists ? t("Update the project guide") : t("Read the whole repository")), el("span", {}, hint)));
}

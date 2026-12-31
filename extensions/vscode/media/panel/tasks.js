import { promptDetail } from "./agentCards.js";
import { post } from "./bridge.js";
import { button, el } from "./dom.js";
import { t, tokensOf } from "./i18n.js";
import { duck, icon } from "./icons.js";
import { setDraft, textarea } from "./messageBox.js";
import { keep, place } from "./pieces.js";
import { outputs, ui } from "./state.js";
import { badModel, isOff, pill, since, time } from "./widgets.js";

/** How a task is, in words. */
function taskState(task) {
  switch (task.state) {
    case "asking": return t("needs your answer");
    case "decide": return t("changes to decide");
    case "working": return t("working");
    case "waiting": return task.paused ? t("waiting for you to start it") : t("in the queue ({0})", task.place);
    case "stopped": return t("half way");
    case "failed": return t("failed");
    default: return t("finished");
  }
}

/** Tasks to start from. In brackets, what the developer has to write. */
function templates(s) {
  const file = s.context.active && s.context.active.path;
  return [
    file ? [t("Raise the test coverage of this file"), t("Raise the test coverage of {0}. Look at which cases have no test, above all errors and limits, and write them as the project's other tests are written. Do not change the code itself: if you find a bug, tell me.", file)] : null,
    [t("Update a dependency"), t("Update the dependency [name] to its latest stable version. Read its notes on what changed, adapt the code that uses it and check that everything still works.")],
    [t("Fix the warnings"), t("Fix the compiler and linter warnings of the project, without silencing them and without changing what the code does. If there are too many, start with the most serious ones and tell me which are left.")],
    [t("Make the failing tests pass"), t("Run the project's tests and fix those that fail. Find the cause of each one: do not delete or weaken any test.")],
    [t("Find a bug"), t("This happens: [what happens and what should happen]. Find the cause, write a test that reproduces it and fix it.")],
    [t("Remove what is not used"), t("Look for code, files and dependencies of the project that nothing uses, and remove those you are sure of. List the doubtful ones for me without touching them.")],
    [t("Apply a guide from the web"), t("Read [address of the page] and apply what it says to this project.")],
  ].filter(Boolean);
}

/** Writes a template in the box, with what is missing selected: nothing is sent yet. */
function useTemplate(text) {
  if (ui.state.mode !== "agent") post("mode", { mode: "agent" });
  setDraft(text);
  textarea.focus();
  const missing = /\[[^\]]+\]/.exec(text);
  if (missing) textarea.setSelectionRange(missing.index, missing.index + missing[0].length);
}

const templateButtons = (s) => el("div", { class: "starters templates" }, templates(s).map(([label, text]) => el("button", { type: "button", class: "starter mode-agent", title: text, onclick: () => useTemplate(text) }, el("strong", { class: "words" }, label), icon("next"))));

/** Which part of the list a task is in: those that need the developer go first. */
const taskGroup = (task) => (["asking", "decide"].includes(task.state) ? "yours" : ["working", "waiting"].includes(task.state) ? "going" : "over");

const TASK_LOOKS = { asking: ["warn", "alert"], decide: ["warn", "edit"], working: ["run", "dots"], waiting: ["idle", "clock"], stopped: ["idle", "stop"], failed: ["bad", "close"] };

const rows = el("div", { class: "task-groups" });
const groupRows = { yours: el("ul", { class: "task-list" }), going: el("ul", { class: "task-list" }), over: el("ul", { class: "task-list" }) };
// What is over is folded, unless there is nothing else.
const overBox = el("details", { class: "over", ontoggle: () => overBox.dataset.auto === String(overBox.open) || outputs.set("over", overBox.open) });

function finished(own, alone) {
  const failed = own.filter((task) => task.state === "failed").length;
  const open = outputs.has("over") ? outputs.get("over") : alone;
  overBox.dataset.auto = String(open);
  if (overBox.open !== open) overBox.open = open;
  place(overBox, [keep("tasks over", [own.length, failed], () => el("summary", { class: "group-title" }, icon("next", "caret"), t("Done"), el("span", { class: "count" }, String(own.length)),
    failed ? pill("bad", "close", t("{0} failed", failed)) : null)), groupRows.over]);
  return overBox;
}

export function taskList(s) {
  const tasks = s.agentTasks;
  const titles = { yours: t("They need you"), going: t("Under way") };
  place(rows, Object.keys(groupRows).flatMap((group) => {
    const own = tasks.filter((task) => taskGroup(task) === group);
    place(groupRows[group], own.map((task) => keep(`task ${task.id}`, task, () => taskRow(task)))); // each on its own: the others keep the focus
    if (group === "over") return own.length ? [finished(own, own.length === tasks.length)] : [];
    return own.length ? [keep(`tasks ${group}`, own.length, () => el("h3", { class: `group-title ${group}` }, titles[group], el("span", { class: "count" }, String(own.length)))), groupRows[group]] : [];
  }));
  return [
    tasks.length ? null : keep("no tasks", [isOff(s.connection), badModel(s.connection), s.connection.connected, s.context.active && s.context.active.path], () => el("div", { class: "welcome" }, duck(isOff(s.connection) || badModel(s.connection) ? "trouble" : "calm", "big"),
      el("h2", {}, t("What shall I take care of?")),
      el("p", { class: "hint" }, t("Describe a whole task below. The agent works in a separate copy of your project: it looks for what it needs, changes files, runs the tests and fixes what fails. At the end you decide what stays.")),
      el("p", { class: "hint" }, t("You can leave several: they are done in order, and you go on with your work meanwhile.")),
      el("h3", {}, t("Or start from one of these")),
      templateButtons(s),
      s.connection.connected ? null : el("p", { class: "hint" }, t("Without a server, try demo mode.")))),
    tasks.length ? keep("tasks", tasks.some((task) => task.paused), () => el("section", { class: "tasks", "aria-label": t("Tasks") },
      tasks.some((task) => task.paused) ? el("div", { class: "row" }, button([icon("play"), t("Start those that wait")], () => post("startQueue"), { class: "small" })) : null,
      rows)) : null,
    tasks.length ? keep("templates", [s.context.active && s.context.active.path], () => el("details", { class: "ideas", open: outputs.get("templates") || false, ontoggle: (event) => outputs.set("templates", event.target.open) },
      el("summary", {}, t("Ready-made tasks")), templateButtons(s))) : null,
    s.busy ? keep("busy", s.busy, () => el("p", { class: "muted", role: "status" }, s.busy)) : null,
  ];
}

function taskRow(task) {
  const open = () => post("openConversation", { id: task.id });
  const [tone, sign] = TASK_LOOKS[task.state] || ["ok", "check"];
  return el("li", { class: `task s-${tone}` },
    el("button", { type: "button", class: "task-open", onclick: open, "aria-label": `${task.title}: ${taskState(task)}` },
      el("span", { class: "task-title" }, task.title || t("(no name)")),
      el("span", { class: "task-under" }, pill(tone, sign, taskState(task)),
        el("span", { class: "muted doing", title: tokensOf(task.tokens) }, task.state === "working" ? task.doing || task.label : time(task.updated)))),
    task.state === "waiting" ? button(icon("close"), () => post("unqueue", { id: task.id }), { class: "clip", title: t("Take it out of the queue"), "aria-label": t("Take it out of the queue") })
      : ["working", "asking"].includes(task.state) ? (task.label === t("On the server") ? null : button(icon("stop"), () => post("cancelTask", { id: task.id }), { class: "clip", title: t("Stop"), "aria-label": t("Stop") }))
        : button(icon("bin"), () => post("deleteConversation", { id: task.id }), { class: "clip", title: t("Delete this task"), "aria-label": t("Delete this task") }),
    task.started ? el("div", { class: "progress-line" }, stepsBar(task.done || 0, task.steps || 0), since(task.started)) : null,
    task.prompt ? taskQuestion(task, open) : null);
}

/** How far the plan is. Without a plan there is nothing to measure. */
export function stepsBar(done, total) {
  if (!total) return el("span", { class: "grow" });
  const step = Math.min(done + 1, total);
  const label = done >= total ? t("All the steps done") : t("Step {0} of {1}", step, total);
  return el("span", { class: "steps-bar" }, el("span", { class: "track", role: "progressbar", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(done) },
    el("span", { class: "fill", style: `width:${Math.round((100 * done) / total)}%` })), el("span", { "aria-hidden": "true" }, label));
}

/** What a task asks, to answer it from the list. A plan is read (and corrected) in the task. */
function taskQuestion(task, open) {
  const p = task.prompt;
  const answer = (value) => post("answer", { id: p.id, value, text: "" });
  return el("div", { class: "prompt task-prompt", role: "group", "aria-label": p.title },
    el("div", { class: "title" }, p.title),
    p.reason ? el("p", { class: "muted" }, p.reason) : null,
    p.kind === "plan" ? null : promptDetail(p),
    p.warning ? el("p", { class: "warning" }, p.warning) : null,
    el("div", { class: "row" },
      p.kind === "plan" ? null : p.options.map((o, i) => button(o.label, () => answer(o.value), { class: i && p.kind === "permission" ? "secondary small" : "small" })),
      p.kind === "permission" ? null : button(p.kind === "plan" ? t("See the plan") : t("Write an answer"), open, { class: p.kind === "plan" ? "small" : "secondary small" })));
}

/** A part of a task, with its title. */
export const part = (name, title, className, ...body) => el("section", { class: `part ${className || ""}`, "aria-label": title },
  el("h3", {}, icon({ report: "check", plan: "document", work: "command", files: "edit" }[name]), el("span", { class: "grow" }, title), className === "working" ? pill("run", "dots", t("working")) : null), ...body);

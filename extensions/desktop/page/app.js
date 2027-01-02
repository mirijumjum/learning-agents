// The page: it shows what the program tells (see src/desk.ts), and asks it for what the developer wants.
import { button, el } from "../panel/dom.js";
import { t } from "../panel/i18n.js";
import { duck, icon } from "../panel/icons.js";
import { markdown } from "../panel/markdown.js";
import { ui } from "../panel/state.js";
import { Composer } from "./composer.js";
import { openServer, updateServer } from "./server.js";

const { send, listen, texts } = globalThis.patogramer;
const $ = (id) => document.getElementById(id);

const { language, bundle } = texts();
ui.bundle = bundle;
ui.state = { language };
document.documentElement.lang = language;

const dark = matchMedia("(prefers-color-scheme: dark)");
const theme = () => document.body.classList.toggle("vscode-light", !dark.matches);
dark.addEventListener("change", theme);
theme();

/** Undefined until the program tells it. */
let state;
/** The answer that is being written: its text and where it is shown. */
let writing;
const composer = new Composer($("composer"), send);

// --- The conversation -------------------------------------------------------------------
const MAX_LINES = 400;

function diffOf({ path, action, diff }) {
  const lines = diff.slice(Math.max(0, diff.indexOf("\n@@") + 1)).trimEnd().split("\n").filter((line) => !/^(---|\+\+\+) /.test(line) || diff.includes("\n@@"));
  const count = (sign) => lines.filter((line) => line.startsWith(sign)).length;
  const row = (line) => el("div", { class: line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "" }, line || " ");
  const body = el("pre", { class: "diff" }, lines.slice(0, MAX_LINES).map(row));
  if (lines.length > MAX_LINES) {
    const more = button(t("Show the whole change"), () => more.replaceWith(...lines.slice(MAX_LINES).map(row)));
    body.append(more);
  }
  const label = { create: t("New"), delete: t("Deleted") }[action] || t("Changed");
  return el("details", { class: "change", open: true },
    el("summary", {}, icon("file"), el("strong", {}, path), el("span", { class: "muted" }, label), el("span", { class: "c-added" }, `+${count("+")}`), el("span", { class: "c-removed" }, `-${count("-")}`)), body);
}

function show(item) {
  switch (item.kind) {
    case "user":
      return el("div", { class: `user ${item.mode}` }, item.text);
    case "text":
      return markdown(item.text);
    case "did":
      return el("div", { class: "did" }, icon("check"), el("span", {}, item.text));
    case "change":
      return diffOf(item);
    default:
      return el("div", { class: item.kind, role: item.kind === "error" ? "alert" : undefined }, item.text);
  }
}

/** Goes on seeing the end, unless the developer went up to read. */
function following(change) {
  const talk = $("talk");
  const atEnd = talk.scrollHeight - talk.scrollTop - talk.clientHeight < 60;
  change();
  if (atEnd) talk.scrollTop = talk.scrollHeight;
}

function add(item) {
  const node = show(item);
  writing = item.kind === "text" ? { text: item.text, node } : undefined;
  following(() => $("talk").append(node));
  if (item.kind === "user") $("talk").scrollTop = $("talk").scrollHeight;
}

/** Many pieces come in the time of one drawing. */
function piece(text) {
  const current = writing;
  if (!current) return;
  current.text += text;
  current.frame ??= requestAnimationFrame(() => {
    current.frame = undefined;
    const node = markdown(current.text);
    following(() => current.node.replaceWith(node));
    current.node = node;
  });
}

// --- What is around it ------------------------------------------------------------------
const nameOf = (folder) => folder.split(/[\\/]/).filter(Boolean).at(-1) || folder;

function side() {
  const { folder, folders, chats, current, running, model, connecting } = state;
  const choose = el("select", { title: folder || "", "aria-label": t("Open folder"), disabled: running, onchange: () => {
    if (choose.value) send({ type: "folder", path: choose.value });
    else send({ type: "pickFolder" });
    choose.value = folder; // until it is open
  } }, folders.map((f) => el("option", { value: f, title: f }, nameOf(f))), el("option", { value: "" }, t("Open another folder…")));
  choose.value = folder || "";
  $("folder").replaceChildren(icon("folder"), folder ? choose : button(t("Open folder"), () => send({ type: "pickFolder" })));
  $("new").replaceChildren(icon("plus"), t("New conversation"));
  $("new").disabled = running || !folder;
  $("chats").setAttribute("aria-label", t("Conversations"));
  $("chats").replaceChildren(...chats.map((chat) => el("div", { class: chat.id === current ? "entry on" : "entry" },
    button(chat.title, () => send({ type: "open", id: chat.id }), { disabled: running, title: chat.title, "aria-current": chat.id === current ? "true" : undefined }),
    button(icon("bin"), () => send({ type: "delete", id: chat.id }), { class: "delete", disabled: running, title: t("Delete"), "aria-label": `${t("Delete")}: ${chat.title}` }))));
  $("connection").className = model ? "s-ok" : connecting ? "s-run" : "s-bad";
  $("connection").replaceChildren(el("i", { class: "light" }), el("span", {}, model || (connecting ? t("Connecting…") : t("Not connected"))), icon("more"));
  $("connection").disabled = running;
}

/** What is said when nothing has been yet. */
function welcome() {
  const talk = $("talk");
  talk.querySelector(".welcome")?.remove();
  if (talk.childElementCount || !state) return;
  const { folder, connection } = state;
  talk.append(el("div", { class: "welcome" }, duck("calm", "big"),
    el("h2", {}, folder ? t("What do we do in {0}?", nameOf(folder)) : "Patogramer"),
    el("p", { class: "muted" }, folder ? t("Chat answers about the project and changes nothing. Program does a task in a copy, and you decide whether to keep it.") : t("Choose the folder of a project to start.")),
    folder ? null : button(t("Open folder"), () => send({ type: "pickFolder" }), { class: "main" }),
    connection ? el("p", { class: "error" }, connection) : null));
}

const MARKS = { done: "check", doing: "command", pending: "minus" };
let asked = 0;

function now() {
  const { working, since, steps, output, question } = state;
  const rows = [];
  if (steps.length) rows.push(el("ul", { class: "plan" }, steps.map((step) => el("li", { class: step.status }, icon(MARKS[step.status]), step.text))));
  if (question) {
    rows.push(el("div", { class: "question", role: "alertdialog", "aria-label": question.title }, el("strong", {}, question.title),
      question.detail ? el("pre", {}, question.detail) : null,
      question.warning ? el("p", { class: "warning" }, question.warning) : null,
      el("div", { class: "row" }, question.options.map(({ key, label }, i) => button(label, () => send({ type: "choose", id: question.id, key }), { class: i ? "" : "main" })))));
  } else if (working) {
    rows.push(el("div", { class: "working" }, duck("work"), el("span", {}, working), el("span", { class: "muted", "data-since": since })));
    if (output) rows.push(el("div", { class: "muted output-line" }, output));
  }
  following(() => $("now").replaceChildren(...rows));
  clock();
  if (question && question.id !== asked) { // not on a button: what is being typed must not answer it
    asked = question.id;
    composer.leave();
  }
}

function clock() {
  for (const node of document.querySelectorAll("[data-since]")) node.textContent = `${Math.max(0, Math.floor((Date.now() - node.dataset.since) / 1000))} s`;
}
setInterval(clock, 1000);

$("new").onclick = () => {
  send({ type: "new" });
  composer.focus();
};
$("connection").onclick = () => openServer($("server"), state, send);

let started = false;
listen((event) => {
  if (event.type === "state") {
    state = event.state;
    side();
    now();
    welcome();
    composer.update(state);
    updateServer($("server"), state);
    if (!started) {
      started = true;
      composer.focus();
      if (!state.model && !state.connecting && !state.connection) setTimeout(() => state.model || state.connecting || openServer($("server"), state, send), 200);
    }
  } else if (event.type === "items") {
    writing = undefined;
    $("talk").replaceChildren(...event.items.map(show));
    $("talk").scrollTop = $("talk").scrollHeight;
  } else if (event.type === "item") {
    $("talk").querySelector(".welcome")?.remove();
    add(event.item);
  } else if (event.type === "piece") {
    piece(event.text);
  } else if (event.type === "files") {
    composer.files = event.files;
  }
});
send({ type: "ready" });

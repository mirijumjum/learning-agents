// Patogramer panel: a chat. The history is on top, the message box at the bottom. It draws the state the
// extension sends; every action is a message back to it. Text from the server is always inserted as text
// (never as HTML). Texts are in English; the extension sends the translations ("i18n" message).
import { post } from "./bridge.js";
import { chat, chatBox } from "./chat.js";
import { composer } from "./composer.js";
import { el } from "./dom.js";
import { t } from "./i18n.js";
import { commandItems } from "./mentions.js";
import { menu } from "./menu.js";
import { grow, setDraft, textarea } from "./messageBox.js";
import { page } from "./pages/page.js";
import { forgetUnused, keep, place, startDrawing } from "./pieces.js";
import { fitQuick } from "./quickActions.js";
import { onRedraw, render } from "./redraw.js";
import { ui } from "./state.js";
import { connection, elsewhere, tabs, threadBar, updateNotice } from "./topBar.js";
import { failureHelp, lessonOffer } from "./welcome.js";
import { tick } from "./widgets.js";

const app = document.getElementById("app");
/** This near the end of the chat (in pixels), it follows what is being written. */
const NEAR_END = 40;
/** What the chat had when it was last drawn, to know whether to scroll to the end. */
let lastCount = -1;
let lastPlace = "";

// --- Drawing -------------------------------------------------------------------------------------
function draw() {
  const s = ui.state;
  if (!s) {
    app.replaceChildren(el("p", { class: "status" }, t("Loading…")));
    return;
  }
  const first = !chatBox.isConnected;
  const atEnd = first || chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < NEAR_END;
  startDrawing();
  place(app, [...topParts(s), ...(s.page ? [page(s)] : chatParts(s))]);
  forgetUnused();
  if (first) grow(textarea);
  fitQuick();
  focusChosenTab(s);
  scrollChat(s, atEnd);
  showFocused(s);
}

/** What is above the chat, and above every page. */
const topParts = (s) => [
  keep("connection", s.connection, () => connection(s) || el("span", { hidden: true })),
  s.update ? keep("update", s.update, () => updateNotice(s.update)) : null,
  keep("tabs", [s.tab, Boolean(s.page), s.agentTasks.map((task) => task.state), s.connection, ui.menuOpen], () => tabs(s)),
  ui.menuOpen ? keep("menu", [s.pages, s.connection, s.completions, s.check, s.thread, Boolean(s.history.length), ui.menuMore], () => menu(s)) : null,
  s.page || s.listing ? null : keep("thread", [s.thread, s.tab, Boolean(s.history.length), Boolean(s.busy)], () => threadBar(s)),
  s.elsewhere.length ? keep("elsewhere", s.elsewhere, () => elsewhere(s)) : null,
];

const chatParts = (s) => [
  chat(s),
  s.failure && s.failure.help && !s.busy && !offersFix(s) ? keep("failure help", s.failure.command, () => failureHelp(s)) : null,
  s.lesson && !s.failure?.help && !s.busy ? keep("lesson", s.lesson, () => lessonOffer(s.lesson)) : null,
  composer(s),
];

/** The empty chat already offers to fix what failed. */
const offersFix = (s) => s.tab === "chat" && !s.history.length && !s.firstSteps;

function focusChosenTab(s) {
  if (ui.focusTab !== s.tab) return;
  ui.focusTab = "";
  document.getElementById(`tab-${s.tab}`).focus();
}

/** To the end when something new comes, unless the developer is reading further up. */
function scrollChat(s, atEnd) {
  for (const output of chatBox.querySelectorAll(".live .output, .check .output")) {
    if (output.closest("details") === null) output.scrollTop = output.scrollHeight;
  }
  const count = s.history.length + (s.busy ? 1 : 0) + (s.prompt ? 1 : 0) + (s.resume ? 1 : 0);
  const where = `${s.tab} ${s.listing}`;
  if (s.listing) {
    if (where !== lastPlace) chatBox.scrollTop = 0;
  } else if (atEnd || count !== lastCount || where !== lastPlace) {
    chatBox.scrollTop = chatBox.scrollHeight;
  }
  lastCount = count;
  lastPlace = where;
}

/** Takes the developer to the message they looked for. */
function showFocused(s) {
  if (!s.focus) return;
  const target = chatBox.querySelector(`[data-id="${CSS.escape(s.focus)}"]`);
  s.focus = undefined; // once: not again when only the panel redraws
  if (!target) return;
  target.scrollIntoView({ block: "center" });
  target.classList.add("flash");
  target.addEventListener("animationend", () => target.classList.remove("flash"), { once: true });
}

// --- Messages of the extension -------------------------------------------------------------------
const RECEIVE = {
  i18n({ bundle, language }) {
    ui.bundle = bundle || {};
    document.documentElement.lang = language || "en";
    render();
  },
  mentions({ seq, items }) {
    if (!ui.mention || seq !== ui.mention.seq) return;
    ui.mention.items = items || [];
    ui.mention.index = 0;
    render();
  },
  teamSaved() {
    ui.writing = null;
    render();
  },
  /** Only what changed comes: the messages from one on, and the names of what is gone. */
  state({ state, from, gone }) {
    const { history = null, ...parts } = state;
    const before = ui.state || { history: [] };
    const now = { ...before, ...parts, history: history ? [...before.history.slice(0, from || 0), ...history] : before.history };
    for (const name of gone || []) delete now[name];
    ui.state = now;
    // Not when another conversation opens: only when this one grows.
    ui.arriving = before.history.length ? before.history[0].id === now.history[0]?.id : Boolean(before.tab) && now.history.length < 3;
    if (ui.mention && ui.mention.command) ui.mention.items = commandItems(ui.mention.query);
    render();
  },
  /** From a menu: what was being written stays in the box, unless the menu brings its own text to edit. */
  input({ text, send }) {
    if (send) {
      if (!ui.state || !ui.state.busy) post("send", { text: text || "" });
    } else if (text) {
      setDraft(text);
    }
    textarea.focus();
  },
};

window.addEventListener("message", ({ data }) => {
  if (Object.hasOwn(RECEIVE, data.type)) RECEIVE[data.type](data);
});

onRedraw(draw);
setInterval(tick, 1000);
render();
post("ready");

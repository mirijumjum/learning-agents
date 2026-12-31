import { post } from "./bridge.js";
import { button, el } from "./dom.js";
import { numbers, share, t, tokensOf } from "./i18n.js";
import { icon } from "./icons.js";
import { menuButton } from "./menu.js";
import { ui } from "./state.js";
import { badModel, dots, isOff } from "./widgets.js";

/** Near the limit of the month, it says so before it is reached. */
function allowanceNote(allowance) {
  const part = allowance ? allowance.used / allowance.tokens : 0;
  if (part < 0.8) return null;
  return el("span", { class: part >= 1 ? "error" : "warning", title: t("{0} of {1} tokens", numbers(allowance.used), numbers(allowance.tokens)) },
    part >= 1 ? t("You have used all your tokens of this month") : t("{0} of this month's tokens used", share(allowance.used, allowance.tokens)));
}

const diagnoseButton = () => button(t("What is wrong?"), () => post("diagnose"), { class: "secondary small", title: t("Checks the connection step by step and says how to fix it") });

/** Only what needs the developer: when all is well, it is in the menu. */

export function connection(s) {
  const c = s.connection;
  if (c.demo) return null;
  if (isOff(c)) {
    return el("header", { class: "top off s-bad" },
      el("span", { class: "dot off", title: c.error || c.server }, c.lost ? t("The server does not answer. Trying again…") : c.error ? t("Not connected: {0}", c.error) : t("Not connected to {0}", c.server)),
      el("span", { class: "row" },
        button(t("Connect"), () => post("connect"), { class: "small" }),
        diagnoseButton(),
        button(t("Server…"), () => post("page", { page: "connection" }), { class: "secondary small" }),
        button(t("Try demo mode"), () => post("demo", { value: true }), { class: "secondary small", title: t("Without a server or a model: example answers and changes") })));
  }
  if (c.user && badModel(c)) {
    return el("header", { class: "top off s-warn" }, el("span", { class: "dot warn" }, badModel(c)),
      el("span", { class: "row" },
        button(t("Connection and model"), () => post("page", { page: "connection" }), { class: "small" }),
        diagnoseButton()));
  }
  if (c.user) {
    const near = allowanceNote(c.allowance);
    return near || !c.enabled ? el("header", { class: "top s-warn" }, near,
      !c.enabled ? el("span", { class: "warning" }, t("The agents are switched off on the server.")) : null) : null;
  }
  if (c.signIn) {
    return el("header", { class: "top sign-in s-warn" },
      el("span", { class: "dot warn" }, t("Connected to {0}", c.server)),
      button(t("Sign in with your company account"), () => post("signIn"), { class: "small" }));
  }
  return el("header", { class: "top sign-in s-warn" },
    el("span", { class: "dot warn", title: c.server }, t("The API token is missing or wrong")),
    button(t("Save the API token…"), () => post("setApiToken"), { class: "small" }));
}

/** A newer version of the extension came with the server. */
export function updateNotice(update) {
  return el("aside", { class: "update", "aria-label": t("New version") },
    el("details", {}, el("summary", {}, t("There is a new version of Patogramer: {0}", update.version)),
      el("ul", {}, update.notes.map((note) => el("li", {}, note)))),
    el("div", { class: "row" },
      update.url ? button(t("Download"), () => post("downloadUpdate"), { class: "small" }) : el("span", { class: "hint" }, t("Ask for it to whoever takes care of Patogramer in your company.")),
      button(t("Not now"), () => post("dismissUpdate"), { class: "secondary small" })));
}

/** The conversation's name: click to see the others. */
export function threadBar(s) {
  const thread = s.thread || { title: "", count: 1 };
  const task = s.tab === "agent";
  const spent = thread.tokens ? t("Used in this conversation: {0}", tokensOf(thread.tokens)) : "";
  return el("nav", { class: "thread", "aria-label": task ? t("Task") : t("Conversation") },
    task ? button(icon("back"), () => post("tab", { tab: "agent" }), { class: "icon", title: t("All the tasks"), "aria-label": t("All the tasks") }) : null,
    task ? el("span", { class: "thread-name static", title: [thread.title, spent].filter(Boolean).join("\n") }, el("span", { class: "label" }, thread.title))
      : el("button", { type: "button", class: "thread-name", title: [t("Conversations: open, rename or delete"), spent].filter(Boolean).join("\n"), onclick: () => post("conversations") },
        el("span", { class: "label" }, thread.title || t("New conversation")),
        thread.count > 1 ? el("span", { class: "count" }, String(thread.count)) : null,
        icon("down", "caret")),
    button(icon("search"), () => post("searchHistory"), { class: "icon", title: t("Search the conversations"), "aria-label": t("Search the conversations") }),
    task ? null : button(icon("plus"), () => post("newConversation"), { class: "icon", title: t("New conversation"), "aria-label": t("New conversation") }),
    s.history.length || thread.count > 1
      ? button(icon("bin"), () => post("deleteConversation"), { class: "icon delete", title: task ? t("Delete this task") : t("Delete this chat"), "aria-label": task ? t("Delete this task") : t("Delete this chat"), disabled: Boolean(s.busy) })
      : null);
}

/** Chat and Agent: the second one says how many tasks need the developer, or that it is working. */
export function tabs(s) {
  const needed = s.agentTasks.filter((task) => ["asking", "decide"].includes(task.state)).length;
  const working = s.agentTasks.some((task) => task.state === "working");
  const tab = (id, label, ...more) => el("button", { type: "button", role: "tab", id: `tab-${id}`, class: "tab", "aria-selected": s.tab === id && !s.page ? "true" : "false", tabindex: s.tab === id ? "0" : "-1", onclick: () => post("tab", { tab: id }) }, icon(id === "chat" ? "ask" : "agent"), label, ...more);
  const other = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const id = s.tab === "agent" ? "chat" : "agent";
    ui.focusTab = id;
    post("tab", { tab: id });
  };
  return el("div", { class: "tabs" },
    el("div", { class: "tablist", role: "tablist", "aria-label": t("Chat or agent"), onkeydown: other },
      tab("chat", t("Chat")),
      tab("agent", t("Agent"),
        needed ? el("span", { class: "needed", title: needYou(needed) }, String(needed), el("span", { class: "sr-only" }, ` ${needYou(needed)}`)) : null,
        working && !needed ? dots({ role: "img", "aria-label": t("working") }) : null)),
    el("span", { class: "grow" }),
    menuButton(s));
}

const needYou = (count) => t("{0} task(s) waiting for you", count);

/** What goes on in the other chats, while this one is open. */
export function elsewhere(s) {
  return el("ul", { class: "elsewhere", "aria-label": t("Working in other chats") }, s.elsewhere.map((chat) => el("li", { class: chat.asking ? "asking s-warn" : "s-run" },
    chat.asking ? icon("alert") : dots(),
    el("span", { class: "label", title: chat.label }, chat.asking ? t("“{0}” needs your answer", chat.title) : t("Working in “{0}”", chat.title)),
    button(t("Go"), () => post("openConversation", { id: chat.id }), { class: chat.asking ? "small" : "secondary small", "aria-label": t("Go to the chat “{0}”", chat.title) }))));
}

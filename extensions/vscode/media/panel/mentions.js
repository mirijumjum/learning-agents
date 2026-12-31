import { post } from "./bridge.js";
import { el } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { setDraft, textarea } from "./messageBox.js";
import { render } from "./redraw.js";
import { ui } from "./state.js";

/** The number of the latest search: an answer to an earlier one is ignored. */
let mentionSeq = 0;

/** The @ being typed just before the cursor, if any: asks the extension for files and symbols. */
export function findMention(box) {
  const before = box.value.slice(0, box.selectionStart);
  const slash = /^\/([a-z0-9-]*)$/i.exec(before);
  if (slash && ui.state && ui.state.pages.team) {
    if (!ui.mention) post("commands"); // the team may have added some
    ui.mention = { start: 0, query: slash[1], command: true, items: commandItems(slash[1]), index: 0 };
    render();
    return;
  }
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) {
    closeMention();
    return;
  }
  const query = match[2];
  const start = before.length - query.length - 1;
  ui.mention = { start, query, items: ui.mention && ui.mention.start === start ? ui.mention.items : [], index: 0, seq: ++mentionSeq };
  post("mention", { query, seq: ui.mention.seq });
}

/** Takes the suggestions away. */
export function closeMention() {
  if (!ui.mention) return;
  ui.mention = null;
  render();
}

/** A key pressed while there are suggestions: it says whether it was for them. */
export function mentionKey(e) {
  const mention = ui.mention;
  if (!mention || !mention.items.length) return false;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const count = mention.items.length;
    mention.index = (mention.index + (e.key === "ArrowDown" ? 1 : count - 1)) % count;
    render();
    return true;
  }
  if ((e.key === "Enter" || e.key === "Tab") && !e.isComposing) {
    chooseMention(mention.items[mention.index]);
    return true;
  }
  if (e.key === "Escape") {
    closeMention();
    return true;
  }
  return false;
}

/** The commands of the team that match what follows the "/". */
export const commandItems = (query) => ui.state.commands.filter((c) => c.name.includes(query.toLowerCase()))
  .sort((a, b) => a.name.indexOf(query) - b.name.indexOf(query)).map((c) => ({ kind: "command", label: c.name, detail: c.hint }));

function chooseMention(item) {
  if (!ui.mention || !item) return;
  const text = textarea.value;
  const end = ui.mention.start + 1 + ui.mention.query.length;
  const insert = `${ui.mention.command ? "/" : "@"}${item.label} `;
  setDraft(text.slice(0, ui.mention.start) + insert + text.slice(end));
  const caret = ui.mention.start + insert.length;
  ui.mention = null;
  if (item.full) post("addMention", { full: item.full });
  render();
  textarea.focus();
  textarea.setSelectionRange(caret, caret);
}

export function mentionList() {
  if (!ui.mention || !ui.mention.items.length) return null;
  return el("ul", { id: "mentions", class: "mentions", role: "listbox", "aria-label": ui.mention.command ? t("Commands of the team") : t("Files, folders, symbols and what a message can bring") },
    ui.mention.items.map((item, i) => el("li", {
      id: `mention-${i}`,
      role: "option",
      class: i === ui.mention.index ? "on" : "",
      "aria-selected": i === ui.mention.index ? "true" : "false",
      onmousedown: (e) => {
        e.preventDefault();
        chooseMention(item);
      },
    },
    el("span", { class: `kind ${item.kind}`, "aria-hidden": "true" }, { special: "@", command: "/" }[item.kind] || icon({ file: "file", folder: "folder" }[item.kind] || "symbol")),
    el("span", { class: "name" }, item.label),
    el("span", { class: "where" }, item.detail))));
}

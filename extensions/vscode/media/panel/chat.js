import { chatList } from "./conversation.js";
import { el } from "./dom.js";
import { place } from "./pieces.js";
import { taskDetail } from "./taskDetail.js";
import { taskList } from "./tasks.js";

export const chatBox = el("main", { id: "chat", class: "chat", "aria-live": "polite" });

export function chat(s) {
  place(chatBox, s.listing ? taskList(s) : s.tab === "agent" ? taskDetail(s) : chatList(s));
  return chatBox;
}

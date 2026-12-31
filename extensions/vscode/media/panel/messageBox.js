import { el } from "./dom.js";
import { remember, ui } from "./state.js";

const MAX_HEIGHT = 220;

/** Where the message is written. It is made once: redrawing around it keeps the cursor and the undo history. */
export const textarea = el("textarea", { id: "input", rows: 1, "aria-autocomplete": "list", "aria-controls": "mentions" });
textarea.value = ui.draft;

/** Changes the text being written, also on screen. */
export function setDraft(text) {
  ui.draft = text;
  remember();
  if (textarea.value !== text) textarea.value = text;
  grow(textarea);
}

/** Makes a text area as tall as its text, up to a limit. */
export function grow(area) {
  area.style.height = "auto";
  area.style.height = `${Math.min(area.scrollHeight, MAX_HEIGHT)}px`;
}

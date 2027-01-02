// Where the developer writes: the text, the mode and the files that can be named with "@".
import { button, el } from "../panel/dom.js";
import { t } from "../panel/i18n.js";
import { icon } from "../panel/icons.js";

const MAX_NAMES = 8;
const MAX_HEIGHT = 220;

export class Composer {
  files = [];
  mode = "chat";
  ready = false;
  running = false;
  found = [];
  at = 0;

  constructor(place, send) {
    this.send = send;
    this.text = el("textarea", { rows: 1, oninput: () => this.typed(), onkeydown: (e) => this.key(e), onclick: () => this.typed(), onblur: () => this.names([]) });
    this.list = el("div", { class: "names", role: "listbox", hidden: true });
    this.modes = ["chat", "code"].map((mode) => button(mode === "chat" ? t("Chat") : t("Program"), () => {
      this.mode = mode;
      this.draw();
      this.focus();
    }, { class: mode }));
    this.go = button("", () => (this.running ? this.send({ type: "stop" }) : this.submit()), { class: "main go" });
    place.append(this.list, this.text, el("div", { class: "row" },
      el("div", { class: "modes", role: "group" }, this.modes), el("span", { class: "muted tip" }, t("Enter sends · Shift+Enter starts another line · @ names a file")), this.go));
    this.draw();
  }

  update({ model, folder, running, question, working }) {
    this.stoppable = !question || Boolean(working); // the last question is answered, not stopped
    this.ready = Boolean(model && folder);
    this.running = running;
    this.draw();
  }

  focus() {
    this.text.focus();
  }

  /** What is typed stops coming here: there is a question to look at. */
  leave() {
    this.text.blur();
  }

  draw() {
    this.text.placeholder = this.mode === "chat" ? t("Ask something about the project…") : t("Describe a task…");
    this.text.setAttribute("aria-label", this.text.placeholder);
    this.text.parentElement.className = this.mode;
    this.modes.forEach((b) => b.setAttribute("aria-pressed", String(b.classList.contains(this.mode))));
    const label = this.running ? t("Stop") : t("Send");
    this.go.replaceChildren(icon(this.running ? "stop" : "send"), label);
    this.go.classList.toggle("main", !this.running);
    this.go.disabled = this.running ? !this.stoppable : (!this.ready || !this.text.value.trim());
  }

  typed() {
    this.text.style.height = "auto";
    this.text.style.height = `${Math.min(MAX_HEIGHT, this.text.scrollHeight)}px`;
    this.draw();
    const word = this.word()?.toLowerCase();
    if (word === undefined) return this.names([]);
    const name = (file) => file.toLowerCase().split("/").pop();
    const found = this.files.filter((file) => file.toLowerCase().includes(word));
    this.names([...found.filter((f) => name(f).startsWith(word)), ...found.filter((f) => !name(f).startsWith(word))].slice(0, MAX_NAMES));
  }

  /** What follows the "@" that is being written. */
  word() {
    return /(?:^|\s)@(\S*)$/.exec(this.text.value.slice(0, this.text.selectionStart))?.[1];
  }

  names(found, at = 0) {
    this.found = found;
    this.at = at;
    this.list.hidden = !found.length;
    // pointerdown, before the text loses the focus and closes the list
    this.list.replaceChildren(...found.map((file, i) => el("div", { role: "option", "aria-selected": String(i === at), onpointerdown: (e) => { e.preventDefault(); this.put(file); } }, file)));
  }

  put(file) {
    const end = this.text.selectionStart;
    this.text.setRangeText(`@${file} `, end - this.word().length - 1, end, "end");
    this.typed();
  }

  key(e) {
    if (e.isComposing) return;
    const { found, at } = this;
    if (found.length && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key) && !e.shiftKey) {
      e.preventDefault();
      if (e.key === "Escape") this.names([]);
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") this.names(found, (at + (e.key === "ArrowUp" ? found.length - 1 : 1)) % found.length);
      else this.put(found[at]);
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      this.submit();
    } else if (e.key === "Escape" && this.running) {
      this.send({ type: "stop" });
    }
  }

  submit() {
    const text = this.text.value.trim();
    if (!text || !this.ready || this.running) return;
    this.send({ type: "send", mode: this.mode, text });
    this.text.value = "";
    this.typed();
  }
}

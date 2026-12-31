import { el } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";

/** Three dots that move: something is going on. */
export const dots = (attrs) => el("span", { class: "typing", ...(attrs || { "aria-hidden": "true" }) }, el("i"), el("i"), el("i"));

/** How something is, always in the same colors: green (well), yellow (it needs you), red (wrong), blue (at it) and grey (nothing yet). */
export const pill = (tone, sign, label) => el("span", { class: `pill s-${tone}` }, sign === "dots" ? dots() : icon(sign), label);

/** Something that is on or off, with a click. */
export const toggleChip = (on, label, title, change, className = "") => el("button", { type: "button", class: ["chip extra", className, on ? "on" : "off"].filter(Boolean).join(" "), "aria-pressed": on ? "true" : "false", title, onclick: change }, icon(on ? "check" : "plus"), label);

/** What a card is, on top of it, apart from what it says. */
export const head = (sign, label, ...more) => el("div", { class: "title head" }, icon(sign), el("span", { class: "grow" }, label), ...more);

/** The time of day of a date. */
export const time = (iso) => {
  const date = new Date(iso);
  return isNaN(date) ? "" : date.toLocaleTimeString(document.documentElement.lang || undefined, { hour: "2-digit", minute: "2-digit" });
};

/** A file by its name, and its folder after it: what is cut in a narrow panel is the folder. */
export function fileName(path, line) {
  const at = path.lastIndexOf("/");
  return [el("strong", {}, path.slice(at + 1) + (line ? `:${line}` : "")), at > 0 ? el("span", { class: "dir" }, path.slice(0, at)) : null];
}

/** Only the name of a file. */
export const plain = (path) => path.slice(path.lastIndexOf("/") + 1);

/** How long something has been going on. The clock moves by itself (see tick). */
export const since = (iso) => el("span", { class: "elapsed", "data-since": iso, "aria-hidden": "true" }, elapsed(iso));

function elapsed(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  if (isNaN(seconds)) return "";
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? t("{0} h {1} min", Math.floor(minutes / 60), minutes % 60) : minutes ? t("{0} min {1} s", minutes, seconds % 60) : t("{0} s", seconds);
}

/** Moves every clock on screen. */
export const tick = () => {
  for (const clock of document.querySelectorAll("[data-since]")) clock.textContent = elapsed(clock.dataset.since);
};

/** The server's mode, in words. */
export const modelsOf = (mode) => ({ palantir: "Palantir", local: t("Local model"), demo: t("Server in demo mode") })[mode] || "";

/** There is no server, or it no longer answers. */
export const isOff = (c) => !c.demo && (!c.connected || c.lost);

/** What is wrong with the model, if the server works. */
export const badModel = (c) => (c.demo ? "" : c.modelState === "down" ? t("The server works, but its model server does not answer.") : c.modelState === "missing" ? t("The model server does not have the model that is set.") : "");

/** The name of a kind of work, also of those that are not a mode of the panel. */
export const modeName = (s, id) => (s.modes.find((m) => m.id === id) || { label: { guide: t("Project guide"), commit: t("Commit"), pr: t("Pull request"), complete: t("Suggestions while typing") }[id] || id }).label;

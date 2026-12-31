import { el } from "./dom.js";

// The duck (from Material Design Icons "duck", Apache 2.0), with the line of the other drawings. It is calm, at work (on
// the water) or in trouble. Constant drawings (no data in them), so parsing them is safe.
const DUCK = "M10,2A5,5 0 0,1 15,7C15,8.7 14.15,10.2 12.86,11.1C14.44,11.25 16.22,11.61 18,12.5C21,14 22,12 22,12C22,12 21,21 15,21H9C9,21 4,21 4,16C4,13 7,12 6,10C2,10 2,6.5 2,6.5C3,7 4.24,7 5,6.65C5.19,4.05 7.36,2 10,2Z";
const DUCK_EYES = { calm: "M9 6.5h.01", work: "M9 6.5h.01", trouble: "M8 5.6l1.9 1.9M9.9 5.6 8 7.5" };

export function duck(mood = "calm", size = "") {
  const template = document.createElement("template");
  template.innerHTML = `<svg viewBox="0 0 24 26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${size ? 1.2 : 1.9}" stroke-linecap="round" stroke-linejoin="round"><g class="swim"><path d="${DUCK}"/><path class="eye" d="${DUCK_EYES[mood]}"/></g>${mood === "work" ? '<path class="water" d="M1 24.5c1.8-1.3 3.7-1.3 5.5 0s3.7 1.3 5.5 0 3.7-1.3 5.5 0 3.7 1.3 5.5 0"/>' : ""}</svg>`;
  return el("span", { class: `avatar ${size} ${mood}` }, template.content.firstChild);
}

// Drawings in the color of the text around them: 16 x 16, all with the same line. Constant (no data in them), as the duck.
const ICONS = {
  agent: "M3.5 6h9v6.5h-9zM8 6V3.2M6 9.2h.01M10 9.2h.01",
  alert: "M8 2.5 14 13H2zM8 6.5v3M8 11.3h.01",
  ask: "M2.5 3.5h11V11H7l-3 2.5V11H2.5z",
  back: "M9.5 3.5 5 8l4.5 4.5",
  bin: "M2.5 4h11M6 4V2.5h4V4M4 4l.6 9.5h6.8L12 4M6.6 6.5v4.5M9.4 6.5v4.5",
  chart: "M2.5 13.5h11M4.5 11V8M8 11V3.5M11.5 11V6",
  check: "M3 8.5 6.5 12 13 4.5",
  clip: "M13 7.3 7.9 12.4a3 3 0 0 1-4.3-4.3l5.5-5.5a2 2 0 0 1 2.9 2.9l-5.5 5.4a1 1 0 0 1-1.4-1.4l4.9-4.9",
  clock: "M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0M8 4.8V8l2.2 1.5",
  close: "M4 4l8 8M12 4l-8 8",
  command: "M3 4.5 6.5 8 3 11.5M8 12h5",
  commit: "M10.5 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M1.5 8h4M10.5 8h4",
  document: "M4 2.5h8v11H4zM6 5.5h4M6 8h4M6 10.5h2.5",
  copy: "M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3",
  down: "M3.5 6 8 10.5 12.5 6",
  edit: "M10.8 2.7l2.5 2.5L5.5 13l-3.2.7.7-3.2z",
  exit: "M6.5 3H3v10h3.5M7 8h6.5M10.8 5.3 13.5 8l-2.7 2.7",
  file: "M4 2.5h5l3 3v8H4zM9 2.5v3h3",
  fix: "M13 4.6a3.3 3.3 0 0 1-4.5 3.9L4.6 12.9a1.2 1.2 0 0 1-1.7-1.7l4.4-3.9A3.3 3.3 0 0 1 11.2 3L9.4 4.8l.3 1.5 1.5.3z",
  folder: "M2.5 4.5a1 1 0 0 1 1-1h3L8 5.5h4.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z",
  info: "M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0M8 7.5V11M8 5h.01",
  learn: "M8 4.2C6.8 3.2 5 3 2.5 3v9.2c2.5 0 4.3.2 5.5 1.2 1.2-1 3-1.2 5.5-1.2V3C11 3 9.2 3.2 8 4.2zM8 4.2v9.2",
  lock: "M4 7.5h8v6H4zM5.5 7.5V5.3a2.5 2.5 0 0 1 5 0v2.2",
  minus: "M4 8h8",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  next: "M6.5 3.5 11 8l-4.5 4.5",
  people: "M8.3 5.2a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0M1.8 13c0-2.3 1.9-3.7 4.2-3.7s4.2 1.4 4.2 3.7M10.5 3.2a2.2 2.2 0 0 1 0 4.1M12 9.6c1.4.5 2.2 1.7 2.2 3.4",
  play: "M5 3.5v9l7.5-4.5z",
  plus: "M8 3v10M3 8h10",
  pulse: "M1.5 8h3l2-4.5 3 9 2-4.5h3",
  refactor: "M13 6.5A5.3 5.3 0 0 0 3.6 5M3.2 2.5V5h2.5M3 9.5a5.3 5.3 0 0 0 9.4 1.5M12.8 13.5V11h-2.5",
  review: "M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8M9.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0",
  save: "M8 2.5V10M5 7l3 3 3-3M3 13.5h10",
  search: "M10.3 10.3 13.5 13.5M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0",
  send: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
  server: "M2.5 3h11v4h-11zM2.5 9h11v4h-11zM5 5h.01M5 11h.01",
  stop: "M4.5 4.5h7v7h-7z",
  symbol: "M6 3C4 3 5 7.2 3 8c2 .8 1 5 3 5M10 3c2 0 1 4.2 3 5-2 .8-1 5-3 5",
  tests: "M6.5 2.5h3M7 2.5v4L3.5 12.2a.9.9 0 0 0 .8 1.3h7.4a.9.9 0 0 0 .8-1.3L9 6.5v-4M5.3 9.5h5.4",
  thumb: "M5 7.2 7.6 2.5c.9 0 1.6.7 1.6 1.6v2.4h3a1.3 1.3 0 0 1 1.3 1.5l-.8 4.3a1.4 1.4 0 0 1-1.4 1.2H5M5 7.2v6.3H2.5V7.2z",
  tune: "M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6M11.5 5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M7.5 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
};
Object.assign(ICONS, { job: ICONS.server, pr: ICONS.commit, guide: ICONS.learn, complete: ICONS.edit });

export function icon(name, className) {
  const template = document.createElement("template");
  template.innerHTML = `<svg class="i" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[name] || ICONS.info}"/></svg>`;
  const drawing = template.content.firstChild;
  if (className) drawing.classList.add(...className.split(" "));
  return drawing;
}

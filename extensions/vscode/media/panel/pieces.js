import { ui } from "./state.js";

/** What is on screen, by name: a piece is built again only when what it shows changes. */
const pieces = new Map();
/** The names of the pieces of the drawing under way. */
const shown = new Set();

/** The piece on screen with this name, or a new one if its inputs changed. */
export function keep(name, inputs, build) {
  const key = JSON.stringify([ui.state.language, inputs]);
  shown.add(name);
  const old = pieces.get(name);
  if (old && old.key === key) return old.node;
  const node = build();
  pieces.set(name, { key, node });
  return node;
}

/** Begins a drawing of the whole panel: see forgetUnused. */
export function startDrawing() {
  shown.clear();
}

/** Forgets the pieces that the drawing under way has not used. */
export function forgetUnused() {
  for (const name of [...pieces.keys()]) {
    if (!shown.has(name)) pieces.delete(name);
  }
}

/** Makes `nodes` the children of `parent` without touching those already in place (selection, focus and open lists stay). */
export function place(parent, nodes) {
  const wanted = nodes.filter(Boolean);
  for (const child of [...parent.childNodes]) {
    if (!wanted.includes(child)) child.remove();
  }
  wanted.forEach((node, i) => {
    if (parent.childNodes[i] !== node) parent.insertBefore(node, parent.childNodes[i] || null);
  });
}

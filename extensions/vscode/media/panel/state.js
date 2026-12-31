import { save, saved } from "./bridge.js";

/** What changes and more than one part of the panel looks at. */
export const ui = {
  draft: saved.draft || "",
  /** The latest state of the extension, or null until it sends the first one. */
  state: null,
  /** The translations of the texts, by their English text. */
  bundle: {},
  /** The @mention being typed: where it starts in the text, what follows the @, and the suggestions. */
  mention: null,
  /** The menu of the top bar is open. */
  menuOpen: false,
  /** A new message comes into the open conversation: it moves as it appears. */
  arriving: false,
  /** With all it has, not only what is used every day. */
  menuMore: false,
  /** The tab to put the focus on when it opens: it was chosen with the arrows. */
  focusTab: "",
  /** The rule or command being written in its page: {kind, name, text, mode, here, isNew}. */
  writing: null,
  /** The sent message that is being changed: {id, text}. */
  editing: null,
  /** The step of a task to go back to: {id, index}. */
  goingBack: null,
  /** The earlier messages of a task are being shown. */
  openEarlier: false,
  /** What goes with the message, and who answers, are being shown whole. */
  contextOpen: Boolean(saved.contextOpen),
  /** The quick actions that do not fit in one line are behind a button. */
  quickOpen: false,
  /** The details of how the agent works are open. */
  tuning: false,
};

/** Keeps the draft and what was open for the next time the panel opens. */
export const remember = () => save({ draft: ui.draft, contextOpen: ui.contextOpen });

/** The messages whose attached files are being shown. */
export const openClips = new Set();
/** The changed files whose other buttons are being shown. */
export const openChanges = new Set();
/** The check outputs the developer opened or closed by hand. */
export const outputs = new Map();

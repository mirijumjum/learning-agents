// The messages of the panel (media/panel): each one is an action of the controller or of one of its parts.
import * as vscode from "vscode";
import type { Controller } from "./controller";
import { t } from "./core/i18n";
import { openAtLine } from "./editorOps";
import type { ModeId } from "./host";

export type PanelMessage = { type: string; [key: string]: unknown };

const MAX_ANSWER = 8000;

export async function handleMessage(controller: Controller, message: PanelMessage): Promise<void> {
  const action = ACTIONS[message.type];
  if (action) {
    await action(controller, message);
  }
}

const text = (value: unknown) => String(value ?? "");

const ACTIONS: Record<string, (c: Controller, m: PanelMessage) => unknown> = {
  ready: (c) => {
    c.notify();
    if (!c.connection.client && !c.connection.error) {
      void c.connection.connect(true);
    }
  },

  // The connection and the settings
  connect: (c) => c.connection.connect(),
  diagnose: (c) => c.pages.diagnose(),
  server: (c, m) => c.pages.setServer(text(m.url)),
  findModels: (c, m) => c.pages.findModels(text(m.url)),
  saveModel: (c, m) => c.pages.saveModel(text(m.url), text(m.strong), text(m.fast)),
  settings: () => vscode.commands.executeCommand("workbench.action.openSettings", "devfactory"),
  demo: (c, m) => c.connection.setDemo(Boolean(m.value)),
  signIn: (c) => c.connection.signIn(),
  signOut: (c) => c.connection.signOut(),
  setApiToken: (c) => c.connection.setApiToken(),
  proposalMode: (c, m) => c.preferences.setProposalMode(text(m.value)),
  agentPermissions: (c, m) => c.preferences.setAgentPermissions(text(m.value)),
  agentPlan: (c, m) => c.preferences.setAgentPlan(Boolean(m.value)),
  pauseSuggestions: (c, m) => c.preferences.pauseSuggestions(Boolean(m.value)),
  suggestIn: (c, m) => c.preferences.suggestIn(text(m.language), Boolean(m.value)),
  lesson: (c, m) => c.answerLesson(Boolean(m.value)),
  agentLevel: (c, m) => c.preferences.setAgentLevel(text(m.value)),
  resolveConflicts: (c) => c.shortcuts.resolveConflicts(),
  setting: (c, m) => c.preferences.set(text(m.name), m.value),

  downloadUpdate: (c) => c.downloadUpdate(),
  dismissUpdate: (c) => c.dismissUpdate(),
  skipFirstSteps: (c) => c.skipFirstSteps(),

  // The message box
  mode: (c, m) => c.tabs.setMode(text(m.mode) as ModeId),
  send: (c, m) => c.messenger.run(text(m.text)),
  tell: (c, m) => c.messenger.tell(text(m.text)),
  quick: (c, m) => c.messenger.run(text(m.text), undefined, text(m.mode) as ModeId),
  toAgent: (c, m) => c.messenger.toAgent(text(m.text)),
  resend: (c, m) => c.messenger.resend(text(m.id), text(m.text)),
  cancel: (c) => c.tasks.cancel(),
  pickFiles: (c) => c.context.pickFiles(),
  addOpenFiles: (c) => c.context.addOpenFiles(),
  removeFile: (c, m) => c.context.removeFile(text(m.path)),
  addMention: (c, m) => c.context.addFiles([vscode.Uri.file(text(m.full))]),
  dropFiles: (c, m) => c.context.addFiles((Array.isArray(m.uris) ? m.uris : []).map((uri) => text(uri).trim()).filter(Boolean).map(droppedUri)),
  mention: async (c, m) => {
    const items = await c.context.suggest(text(m.query)).catch(() => []);
    c.post({ type: "mentions", seq: m.seq, items: items.map(({ kind, label, detail, full, line }) => ({ kind, label, detail, full, line })) });
  },
  commands: (c) => c.pages.refreshCommands(),
  includeActive: (c, m) => {
    c.context.includeActive = Boolean(m.value);
    c.notify();
  },
  includeRelated: (c, m) => {
    c.context.includeRelated = Boolean(m.value);
    c.notify();
  },
  includeTerminal: (c, m) => {
    c.context.includeTerminal = Boolean(m.value);
    c.notify();
  },
  includeGuide: (c, m) => {
    c.guide.include = Boolean(m.value);
    c.notify();
  },
  explore: (c, m) => c.setExplore(Boolean(m.value)),

  // The chat
  starter: (c, m) => c.shortcuts.starter(text(m.action)),
  answer: (c, m) => c.tasks.answer(text(m.id), { value: text(m.value), text: text(m.text).trim().slice(0, MAX_ANSWER) }),
  retry: (c) => c.messenger.retry(),
  resume: (c) => c.messenger.resume(),
  goBack: (c, m) => c.messenger.goBack(text(m.id), Number(m.index), text(m.text)),
  doIt: (c, m) => c.messenger.doIt(text(m.id)),
  finding: (c, m) => c.shortcuts.openFinding(text(m.id), Number(m.index)),
  fixFindings: (c, m) => c.shortcuts.fixFindings(text(m.id), m.index === undefined ? undefined : Number(m.index)),
  openLink: (c, m) => c.openLink(text(m.id), text(m.text)),
  openFile: (c, m) => {
    const { root } = c.context;
    return root && c.guard(() => openAtLine(root, text(m.path), 1));
  },
  copy: async (c, m) => {
    const entry = c.history.find(text(m.id));
    if (entry?.role === "assistant" && (entry.kind === "answer" || entry.kind === "agent")) {
      await vscode.env.clipboard.writeText(entry.text);
      c.say(t("Answer copied."));
      c.notify();
    }
  },
  rate: (c, m) => c.rate(text(m.id), Boolean(m.good)),
  again: (c, m) => c.messenger.askAgain(text(m.id), text(m.reason), text(m.text)),
  explainFailure: (c) => c.shortcuts.helpWithFailure(false),
  fixFailure: (c) => c.shortcuts.helpWithFailure(true),
  dismissFailure: (c) => c.shortcuts.dismissFailure(),
  runCheck: (c) => c.runCheck(),
  fixCheck: (c, m) => c.shortcuts.fixCheck(text(m.id)),
  learnProject: (c) => c.learnProject(),
  commitMessage: (c) => c.git.commitMessage(),
  prDescription: (c) => c.git.prDescription(),

  // The proposal
  diff: (c, m) => c.proposals.showDiff(text(m.id)),
  showInFile: (c, m) => c.proposals.showInFile(text(m.id)),
  apply: (c, m) => c.proposals.apply(text(m.id)),
  discard: (c, m) => c.proposals.discard(text(m.id)),
  applyAll: (c) => c.proposals.applyAll(),
  discardAll: (c) => c.proposals.discardAll(),
  reviewProposal: (c) => c.shortcuts.reviewProposal(),
  undoRound: (c, m) => c.proposals.undoRound(text(m.id)),

  // The tabs and the queue of the agent
  tab: (c, m) => c.tabs.show(text(m.tab)),
  startQueue: (c) => c.queue.startAll(),
  unqueue: (c, m) => c.messenger.unqueue(text(m.id)),
  cancelTask: (c, m) => c.tasks.cancel(text(m.id)),

  // The conversations
  newConversation: (c) => c.conversations.newConversation(),
  deleteConversation: (c, m) => c.conversations.remove(m.id === undefined ? undefined : text(m.id)),
  clearHistory: (c) => c.clearHistory(),
  conversations: (c) => c.conversations.pick(),
  openConversation: (c, m) => c.conversations.open(text(m.id)),
  searchHistory: (c) => c.conversations.search(),
  exportConversation: (c) => c.conversations.export(),
  projectNotes: (c) => c.openNotes(),
  forgetPermissions: (c) => c.forgetPermissions(),

  // The other pages
  page: (c, m) => c.pages.show(text(m.page)),
  saveTeam: async (c, m) => {
    const saved = await c.pages.save({ kind: text(m.kind), name: text(m.name), text: text(m.text), mode: text(m.mode), here: Boolean(m.here) }, Boolean(m.isNew));
    if (saved) {
      c.post({ type: "teamSaved" });
    }
  },
  deleteTeam: (c, m) => c.pages.remove(text(m.kind), text(m.name)),
  usage: (c, m) => c.pages.setUsage(text(m.from), text(m.to), Boolean(m.everybody)),
  week: (c, m) => c.pages.setWeek(Number(m.weeks)),
  setLimit: (c, m) => c.pages.setLimit(text(m.user), m.tokens === null ? null : Number(m.tokens)),
  saveUsage: (c) => c.pages.saveUsage(),
};

/** A dropped file: a URI, or a path of the system. */
function droppedUri(value: string): vscode.Uri {
  return /^[a-z][\w+.-]+:/i.test(value) && !/^[a-z]:[\\/]/i.test(value) ? vscode.Uri.parse(value, true) : vscode.Uri.file(value);
}

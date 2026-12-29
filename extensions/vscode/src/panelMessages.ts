// The messages of the panel (media/panel.js): each one is an action of the controller or of one of its parts.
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
      void c.connect(true);
    }
  },

  // The connection and the settings
  connect: (c) => c.connect(),
  diagnose: (c) => c.pages.diagnose(),
  settings: () => vscode.commands.executeCommand("workbench.action.openSettings", "devfactory"),
  demo: (c, m) => c.setDemo(Boolean(m.value)),
  signIn: (c) => c.signIn(),
  signOut: (c) => c.signOut(),
  setApiToken: (c) => c.setApiToken(),
  proposalMode: (c, m) => c.setProposalMode(text(m.value)),
  agentPermissions: (c, m) => c.setAgentPermissions(text(m.value)),
  agentPlan: (c, m) => c.setAgentPlan(Boolean(m.value)),
  toggleCompletions: (c) => c.toggleCompletions(),
  pauseSuggestions: (c, m) => c.pauseSuggestions(Boolean(m.value)),
  suggestIn: (c, m) => c.suggestIn(text(m.language), Boolean(m.value)),
  lesson: (c, m) => c.answerLesson(Boolean(m.value)),
  agentLevel: (c, m) => c.setAgentLevel(text(m.value)),
  resolveConflicts: (c) => c.resolveConflicts(),
  setting: (c, m) => c.setSetting(text(m.name), m.value),

  downloadUpdate: (c) => c.downloadUpdate(),
  dismissUpdate: (c) => c.dismissUpdate(),
  skipFirstSteps: (c) => c.skipFirstSteps(),

  // The message box
  mode: (c, m) => c.setMode(text(m.mode) as ModeId),
  send: (c, m) => c.run(text(m.text)),
  tell: (c, m) => c.tell(text(m.text)),
  quick: (c, m) => c.run(text(m.text), undefined, text(m.mode) as ModeId),
  toAgent: (c, m) => c.toAgent(text(m.text)),
  resend: (c, m) => c.resend(text(m.id), text(m.text)),
  cancel: (c) => c.cancel(),
  pickFiles: (c) => c.pickFiles(),
  addOpenFiles: (c) => c.addOpenFiles(),
  removeFile: (c, m) => c.context.removeFile(text(m.path)),
  addMention: (c, m) => c.addFiles([vscode.Uri.file(text(m.full))]),
  dropFiles: (c, m) => c.addFiles((Array.isArray(m.uris) ? m.uris : []).map((uri) => text(uri).trim()).filter(Boolean).map(droppedUri)),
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
  starter: (c, m) => c.starter(text(m.action)),
  answer: (c, m) => c.tasks.answer(text(m.id), { value: text(m.value), text: text(m.text).trim().slice(0, MAX_ANSWER) }),
  retry: (c) => c.retry(),
  resume: (c) => c.resume(),
  goBack: (c, m) => c.goBack(text(m.id), Number(m.index), text(m.text)),
  doIt: (c, m) => c.doIt(text(m.id)),
  finding: (c, m) => c.openFinding(text(m.id), Number(m.index)),
  fixFindings: (c, m) => c.fixFindings(text(m.id), m.index === undefined ? undefined : Number(m.index)),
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
  explainFailure: (c) => c.helpWithFailure(false),
  fixFailure: (c) => c.helpWithFailure(true),
  dismissFailure: (c) => c.dismissFailure(),
  runCheck: (c) => c.runCheck(),
  fixCheck: (c, m) => c.fixCheck(text(m.id)),
  learnProject: (c) => c.learnProject(),
  commitMessage: (c) => c.commitMessage(),
  prDescription: (c) => c.prDescription(),

  // The proposal
  diff: (c, m) => c.proposals.showDiff(text(m.id)),
  showInFile: (c, m) => c.proposals.showInFile(text(m.id)),
  apply: (c, m) => c.proposals.apply(text(m.id)),
  discard: (c, m) => c.proposals.discard(text(m.id)),
  applyAll: (c) => c.applyAll(),
  discardAll: (c) => c.discardAll(),
  reviewProposal: (c) => c.reviewProposal(),
  undoRound: (c, m) => c.undoRound(text(m.id)),

  // The tabs and the queue of the agent
  tab: (c, m) => c.showTab(text(m.tab)),
  startQueue: (c) => c.queue.startAll(),
  unqueue: (c, m) => c.unqueue(text(m.id)),
  cancelTask: (c, m) => c.tasks.cancel(text(m.id)),

  // The conversations
  newConversation: (c) => c.newConversation(),
  deleteConversation: (c, m) => c.deleteConversation(m.id === undefined ? undefined : text(m.id)),
  clearHistory: (c) => c.clearHistory(),
  conversations: (c) => c.pickConversation(),
  openConversation: (c, m) => c.conversations.open(text(m.id)),
  searchHistory: (c) => c.searchHistory(),
  exportConversation: (c) => c.exportConversation(),

  // The full tasks, that run on the server
  cancelJob: (c) => c.guard(() => c.jobs.cancel()),
  downloadJob: (c) => c.jobs.download(),
  listJobs: (c) => c.jobs.listMine(),
  followJob: (c, m) => {
    const id = text(m.id);
    c.jobs.list = undefined;
    if (!c.history.all.some((e) => e.role === "assistant" && e.kind === "job" && e.job === id)) {
      c.history.add({ role: "assistant", kind: "job", job: id, prompt: text(m.prompt) });
    }
    void c.jobs.watch(id);
  },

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

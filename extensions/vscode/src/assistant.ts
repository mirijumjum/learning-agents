// What is asked of the models: a question, a change, a task for the agent or a review. Each one runs as a task of a
// chat and leaves there an answer, a proposal or a list of findings.
import * as fs from "node:fs";
import * as path from "node:path";
import type { Agent } from "./agent";
import type { AgentResult } from "./agent/result";
import type { Connection } from "./connection";
import type { ContextFiles, ReadContext } from "./contextFiles";
import type { Entry } from "./core/history";
import { t } from "./core/i18n";
import type { About, Proposal, SourceFile, ToolCall } from "./core/models";
import { ProposalConversation } from "./core/proposal";
import { proposalSoFar } from "./core/proposalText";
import type { SavedRun } from "./core/savedRuns";
import { CancelledError, PatolinkApi } from "./core/serverClient";
import { Tools, askWithTools } from "./core/toolLoop";
import { MAX_CONTEXT_CHARS, gitDiff, projectName, samePath } from "./core/workspace";
import { Host, Task, settings } from "./host";
import { describeCall, projectTools } from "./projectTools";
import type { Proposals } from "./proposals";

interface Request {
  /** What the developer wrote, and what the model gets with it. */
  text: string;
  full: string;
  context: ReadContext;
  guide: string | undefined;
}

/** A task of the agent that goes on. */
interface GoOn {
  resume: SavedRun;
  /** The message where it stopped. */
  from?: string;
  /** It goes back to one of its steps, to do this instead. */
  instead?: string;
}

export class Assistant {
  constructor(
    private readonly host: Host,
    private readonly connection: Connection,
    private readonly context: ContextFiles,
    private readonly proposals: Proposals,
    private readonly agent: Agent,
    /** The model may look at the project by itself. */
    private readonly explores: () => boolean,
  ) {
    agent.copied = (thread) => void this.giveBack(thread);
  }

  /** The files go back to showing what is proposed in the open chat, when a task of another one took it out. */
  private async giveBack(thread: string): Promise<void> {
    const open = this.host.history.current.id;
    if (open !== thread) {
      await this.proposals.showAgain(open);
    }
  }

  private tools(root: string, known: SourceFile[], onCall: (call: ToolCall) => void): Tools | undefined {
    return root && this.explores() ? projectTools(root, this.connection.info?.tool_chars ?? 60_000, known, onCall) : undefined;
  }

  private used(task: Task, tokens: number): void {
    task.spent(tokens);
    task.say(this.host.isDemo ? "" : t("{0} tokens.", tokens));
  }

  /** Answers a question; with a server that streams, the answer appears as it is written. */
  async answer(client: PatolinkApi, task: Task, { full, context, guide }: Request): Promise<void> {
    const about: About = context.root ? { project: await projectName(context.root) } : {};
    const request = { question: full, files: context.files, selection: context.selection, guide, ...about };
    if (!this.connection.streams) {
      const { answer, tokens } = await client.ask(request, task.signal);
      task.reply({ role: "assistant", kind: "answer", text: answer, tokens });
      this.used(task, tokens);
      return;
    }
    const { history } = this.host;
    const entry = task.reply({ role: "assistant", kind: "answer", text: "", streaming: true });
    const looked: string[] = [];
    let text = "";
    const show = (change: Partial<Extract<Entry, { kind: "answer" }>>) => {
      history.update(entry.id, change as Partial<Entry>, false);
      this.host.notifySoon();
    };
    try {
      const tools = this.tools(context.root, context.files, (call) => {
        looked.push(describeCall(call));
        show({ looked: [...looked] });
      });
      const { reply, tokens } = await askWithTools((use) => {
        text = ""; // what it said before looking at something is not the answer
        show({ text });
        return client.askStream({ ...request, ...use }, (piece) => {
          text += piece;
          show({ text });
        }, task.signal);
      }, tools, task.signal);
      history.update(entry.id, { text: reply.answer || text, streaming: false, tokens } as Partial<Entry>);
      this.used(task, tokens);
    } catch (error) {
      if (text) {
        history.update(entry.id, { text, streaming: false });
      } else {
        history.removeEntry(entry.id);
      }
      throw error;
    }
  }

  /** Proposes a change, or refines the one this chat already has. */
  async propose(client: PatolinkApi, task: Task, kind: string, { text, full, context, guide }: Request): Promise<void> {
    const { root, active, selection } = context;
    const earlier = this.proposals.of(task.thread);
    await this.proposals.withdraw(); // a new round replaces what is shown in the files
    const looked: string[] = [];
    let conversation: ProposalConversation;
    let proposal: Proposal;
    let used: number;
    let entry: Entry | undefined;
    const show = (written: string) => {
      const soFar = proposalSoFar(written);
      if (soFar) {
        entry ??= task.reply({ role: "assistant", kind: "answer", text: "", streaming: true });
        this.host.history.update(entry.id, { text: soFar } as Partial<Entry>, false);
        this.host.notifySoon();
      }
    };
    try {
      const files = await this.context.reread(root, context.files);
      if (earlier && samePath(root, earlier.root)) {
        conversation = earlier.conversation;
        conversation.kind = kind;
        conversation.follow(files, selection, active);
      } else {
        conversation = new ProposalConversation(kind, files, selection, active); // nothing to refine there
      }
      const asked = { ...conversation.request(full, guide), project: await projectName(root) };
      const tools = this.tools(root, asked.files, (call) => {
        looked.push(describeCall(call));
        task.working(looked.at(-1)!);
      });
      const { reply, opened, tokens } = await askWithTools((use) => client.propose({ ...asked, ...use }, task.signal, show), tools, task.signal);
      this.used(task, tokens);
      const unread = await this.proposals.overwritten(root, reply, [...asked.files, ...opened]);
      if (unread) {
        throw new Error(t("The model wanted to replace {0} without having read it whole, so nothing was changed. Add the file to the message and try again.", unread));
      }
      conversation.open(opened);
      proposal = reply;
      used = tokens;
    } catch (error) {
      await this.proposals.showAgain(task.thread); // nothing came: what was waiting for a decision goes back
      throw error;
    } finally {
      if (entry) {
        this.host.history.removeEntry(entry.id); // the proposal goes in its place
      }
    }
    await this.proposals.present(task, { conversation, instruction: text, proposal, root, active, looked, tokens: used, mode: settings().proposalMode });
  }

  /** Lets the agent do a task in a copy of the project, and shows what it changed as a proposal. */
  async work(client: PatolinkApi, task: Task, what: Request | GoOn): Promise<void> {
    const { info } = this.connection;
    if (!info?.features?.includes("agent")) {
      throw new Error(t("This server does not offer the agent mode: it is an old version, or it is switched off there."));
    }
    const saved = "resume" in what ? what.resume : undefined;
    const root = "resume" in what ? what.resume.root : what.context.root;
    const active = "resume" in what ? what.resume.active : what.context.active;
    const text = "resume" in what ? what.resume.task : what.text;
    const live = this.proposals.of(task.thread);
    const earlier = live && samePath(root, live.root) ? live : undefined;
    const undecided = earlier?.conversation.changes.filter((c) => c.status === "pending").map((c) => ({ path: c.path, content: c.after, bytes: c.document?.after })) ?? [];
    await this.proposals.withdraw(); // the files as they are, without what is only proposed
    let result: AgentResult;
    try {
      result = "resume" in what
        ? await this.agent.resume(client, info, task, what.resume, what.instead === undefined ? earlier && undecided : undefined, what.instead)
        : await this.agent.start(client, info, task, what, undecided);
    } catch (error) {
      await this.proposals.showAgain(task.thread);
      await this.giveBack(task.thread);
      throw error;
    }
    if ("resume" in what && what.from) {
      this.agent.forget(what.from);
    }
    if (result.failure) {
      task.failed(result.failure);
    }
    if (!result.changes.length && !result.documents.length && !undecided.length && !saved) {
      await this.proposals.showAgain(task.thread);
      return;
    }
    const existing = new Set(result.files.map((f) => f.path));
    const proposal: Proposal = {
      summary: result.summary, tokens: result.tokens, documents: result.documents,
      changes: result.changes.map(({ path: name, content }) => ({ path: name, action: content === undefined ? "delete" : existing.has(name) ? "modify" : "create", content: content ?? "", diff: "" })),
    };
    const { agentPermissions, proposalMode: asked } = settings();
    const mode = agentPermissions === "auto" && result.sound ? "auto" : asked === "diff" ? "diff" : "review";
    await this.proposals.present(task, { conversation: new ProposalConversation("edit", result.files, undefined, active), instruction: text, proposal, root, active, looked: [], mode });
  }

  /** Reviews what is not committed yet. */
  async reviewChanges(client: PatolinkApi, task: Task, request: string): Promise<void> {
    const start = this.context.startPath();
    if (!start) {
      throw new Error(t("Open a folder or a file of the repository so Patogramer knows what to review."));
    }
    const root = this.context.root ?? this.context.rootFor(start);
    if (!fs.existsSync(path.join(root, ".git"))) {
      throw new Error(t("{0} is not a Git repository.", root));
    }
    const diff = await gitDiff(root, MAX_CONTEXT_CHARS, task.signal);
    if (!diff.trim()) {
      throw new Error(t("There are no uncommitted changes in the repository."));
    }
    await this.review(client, task, { diff, request, root, source: t("Your uncommitted changes") });
  }

  async review(client: PatolinkApi, task: Task, { diff, request, root, source }: { diff: string; request: string; root: string; source: string }): Promise<void> {
    const { summary, findings, tokens } = await client.review({ diff, request, files: [], project: await projectName(root) }, task.signal);
    if (task.signal.aborted) {
      throw new CancelledError();
    }
    task.reply({ role: "assistant", kind: "review", source, summary, findings, root, tokens });
    this.used(task, tokens);
  }
}

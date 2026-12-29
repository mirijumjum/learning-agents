import { conflictsIn, keepBoth } from "./conflicts";
import { withoutContext } from "./context";
import { t } from "./i18n";
import {
  AgentRequest, AskRequest, AskResponse, CompleteRequest, Completion, NextEdit, NextEditRequest, GuidePart, GuideRequest, Job, JobRequest, JobSummary, KINDS, Proposal, ProposeRequest, Rating, Review, ReviewRequest, ServerInfo, ServerStatus, Summary, SummaryRequest, TeamItem, ToolStep, UsageReport, WeekSummary, WhoAmI,
} from "./models";
import { CancelledError, DevFactoryApi } from "./serverClient";
import { COMMITS_FILE, COMMIT_PROMPT, DIFF_FILE, PR_PROMPT, demoCommitMessage, demoPrDescription } from "./gitText";
import { addDays } from "./usage";
import { zip } from "./zip";

/** Marks the comment the demo adds, so a refinement replaces it instead of adding another. */
export const DEMO_MARKER = "Patogramer demo";

type Comment = { start: string; end?: string };

const LINE_COMMENTS: Record<string, string> = {
  "//": "cs csx js mjs cjs jsx ts tsx java c h cc cpp cxx hpp hh go rs swift kt kts scala dart php fs fsx groovy gradle scss less proto jsonc",
  "#": "py pyw rb sh bash zsh ps1 psm1 psd1 yml yaml toml r pl pm conf cfg ini properties tf hcl cmake dockerfile makefile gitignore env",
  "--": "sql lua hs",
  "'": "vb vbs bas",
  "REM": "bat cmd",
  "%": "tex m erl",
  ";": "asm clj lisp",
};
const BLOCK_COMMENTS: Record<string, Comment> = {
  html: { start: "<!--", end: "-->" },
  htm: { start: "<!--", end: "-->" },
  xml: { start: "<!--", end: "-->" },
  xaml: { start: "<!--", end: "-->" },
  csproj: { start: "<!--", end: "-->" },
  vbproj: { start: "<!--", end: "-->" },
  props: { start: "<!--", end: "-->" },
  targets: { start: "<!--", end: "-->" },
  config: { start: "<!--", end: "-->" },
  resx: { start: "<!--", end: "-->" },
  svg: { start: "<!--", end: "-->" },
  md: { start: "<!--", end: "-->" },
  vue: { start: "<!--", end: "-->" },
  razor: { start: "@*", end: "*@" },
  cshtml: { start: "@*", end: "*@" },
  css: { start: "/*", end: "*/" },
};

/** How to write a comment in this file, or undefined if the format has none (JSON). */
export function commentSyntax(path: string): Comment | undefined {
  const name = path.toLowerCase().split("/").pop() ?? "";
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  if (extension === "json") {
    return undefined;
  }
  if (BLOCK_COMMENTS[extension]) {
    return BLOCK_COMMENTS[extension];
  }
  for (const [start, extensions] of Object.entries(LINE_COMMENTS)) {
    if (extensions.split(" ").includes(extension)) {
      return { start };
    }
  }
  return { start: "//" }; // unknown: the most common style
}

function kindText(kind: string): string {
  switch (kind) {
    case "tests":
      return t("the tests for this code would go here");
    case "fix":
      return t("the fix would go here");
    case "refactor":
      return t("the refactoring would go here");
    case "document":
      return t("the documentation would go here");
    default:
      return t("example change");
  }
}

/**
 * The file with one demo comment: above the selected lines, or at the top (after a shebang or an XML
 * declaration). An earlier demo comment is removed first, so refinements replace it.
 */
export function addDemoComment(path: string, content: string, instruction: string, kind: string, selectionLine?: number): string | undefined {
  const syntax = commentSyntax(path);
  if (!syntax) {
    return undefined;
  }
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let target = selectionLine && selectionLine >= 1 ? Math.min(selectionLine - 1, lines.length) : 0;
  const kept: string[] = [];
  lines.forEach((line, index) => {
    if (line.includes(DEMO_MARKER)) {
      if (index < target) {
        target--;
      }
    } else {
      kept.push(line);
    }
  });
  if (!selectionLine && kept.length > 0 && (kept[0].startsWith("#!") || kept[0].startsWith("<?xml"))) {
    target = 1;
  }
  const indent = (kept[target] ?? "").match(/^\s*/)?.[0] ?? "";
  const what = instruction.replace(/\s+/g, " ").trim().slice(0, 120) || kindText(kind);
  const text = `${DEMO_MARKER}: ${t("example proposal, no model was used")} (${what})`.replace(/\*\//g, "* /").replace(/-->/g, "- ->");
  kept.splice(target, 0, `${indent}${syntax.start} ${text}${syntax.end ? ` ${syntax.end}` : ""}`);
  return kept.join("\n");
}

/** The file and first new line in a unified diff, for the demo finding. */
export function firstChangedLine(diff: string): { path: string; line: number } | undefined {
  let path: string | undefined;
  let line = 0;
  for (const text of diff.split("\n")) {
    if (text.startsWith("+++ ")) {
      const target = text.slice(4).trim();
      path = target.startsWith("b/") ? target.slice(2) : undefined;
      continue;
    }
    const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!path || text.startsWith("--- ") || text.startsWith("diff ")) {
      continue;
    }
    if (text.startsWith("+")) {
      return { path, line: Math.max(1, line) };
    }
    if (text.startsWith(" ")) {
      line++;
    }
  }
  return undefined;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function timestamp(date: Date): string {
  return `${date.toISOString().slice(0, 19)}+00:00`; // the server's format
}

function demoItem(kind: TeamItem["kind"], name: string, text: string, mode = ""): TeamItem {
  return { kind, name, text, mode, project: "", author: t("demo"), updated: timestamp(new Date()), editable: true };
}

interface DemoJob {
  id: string;
  prompt: string;
  created: number;
  cancelled: boolean;
}

/**
 * Stands in for the DevFactory server, with no server, model or network: to try the extension.
 * The chat always gives the same answer; proposals add a comment to the open file.
 */
export class DemoClient implements DevFactoryApi {
  readonly baseUrl = "demo://devfactory/";
  private readonly jobs = new Map<string, DemoJob>();
  private nextJob = 1;
  /** Rules and commands: they last until VS Code closes. */
  private items: TeamItem[] | undefined;
  /** The tokens a month of each person; "" is everybody's. */
  private readonly limits = new Map<string, number>([["", 2_000_000], ["ana@example.com", 5_000_000]]);
  private readonly ratings = new Map([["agent", { good: 14, bad: 5 }], ["fix", { good: 9, bad: 4 }], ["ask", { good: 31, bad: 2 }]]);

  constructor(
    private readonly delayMs = 600,
    private readonly stepMs = 1500,
  ) {}

  async info(): Promise<ServerInfo> {
    return { name: "DevFactory", version: "demo", mode: "demo", auth: "demo", enabled: true, kinds: [...KINDS], languages: ["en"], features: ["ask_stream", "project_guide", "tools", "agent", "agent_plan", "usage", "limits", "summary", "team", "complete", "next_edit", "model_choice", "feedback", "status"], mcp_allowed: ["*"] };
  }

  async whoami(): Promise<WhoAmI> {
    return { user: t("demo"), auth: "demo", mode: "demo", manager: true, models: { strong: "demo", fast: "demo" } };
  }

  async ask(request: AskRequest, signal?: AbortSignal): Promise<AskResponse> {
    await pause(this.delayMs, signal);
    const diff = request.files.find((f) => f.path === DIFF_FILE)?.content;
    if (diff !== undefined && request.question === COMMIT_PROMPT) {
      return { answer: demoCommitMessage(diff), tokens: 0 };
    }
    if (diff !== undefined && request.question === PR_PROMPT) {
      return { answer: demoPrDescription(diff, request.files.find((f) => f.path === COMMITS_FILE)?.content ?? ""), tokens: 0 };
    }
    return {
      answer: t(
        "**Demo mode.** This answer is always the same: Patogramer is not connected to a server, so no model has read your code.\n\nWhat you can try:\n\n- **Edit**, **Tests**, **Fix**, **Refactor** and **Document** propose a comment in the open file (above the selection, if there is one). It appears in the file as a green line, with Keep and Discard above it; or write another message to refine it.\n- **Review changes** gives an example finding on your first uncommitted change.\n- **Full task** shows simulated progress and gives you a small zip.\n\nTo use the real agents, turn off demo mode and connect to your DevFactory server.",
      ),
      tokens: 0,
    };
  }

  /** The same answer as ask, a few words at a time, as a model would write it. */
  async askStream(request: AskRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    if (request.tools?.includes("search_code") && !request.steps?.length) {
      // A real search, of the longest word, to show what the model can do by itself.
      await pause(this.delayMs / 2, signal);
      const words = withoutContext(request.question).match(/[\p{L}\p{N}_]+/gu) ?? ["TODO"];
      const query = words.reduce((a, b) => (b.length > a.length ? b : a));
      return { answer: "", tokens: 0, calls: [{ id: "demo-1", name: "search_code", arguments: { query } }] };
    }
    const { answer } = await this.ask(request, signal);
    for (const piece of answer.match(/\S+\s*|\s+/g) ?? []) {
      await pause(this.stepMs > 100 ? 12 : 0, signal);
      onText(piece);
    }
    return { answer, tokens: 0 };
  }

  /** A small task: a plan, a change and a command, all of them real, to see how the agent works and asks. */
  async agentStream(request: AgentRequest, onText: (piece: string) => void, signal?: AbortSignal): Promise<AskResponse> {
    await pause(this.delayMs, signal);
    const earlier = request.steps ?? [];
    const planned = (step: ToolStep) => step.calls.some((c) => c.name === "propose_plan");
    const done = earlier.filter((step) => !planned(step)).length;
    const steps = [t("Look at the project"), t("Change a file"), t("Try it")];
    const last = earlier.at(-1);
    if (request.tools?.includes("propose_plan") && !done && !request.last && !(last && planned(last) && last.results.some((r) => r.text.startsWith("The developer approves")))) {
      const notes = earlier.length ? t("Another example plan: the demo always makes the same one.") : t("An example plan: change, add or delete steps, and then let it start.");
      return { answer: "", tokens: 0, calls: [{ id: `demo-plan-${earlier.length}`, name: "propose_plan", arguments: { steps, notes } }] };
    }
    const plan = (doing: number) => ({ steps: steps.map((text, i) => ({ text, status: i < doing ? "done" : i === doing ? "doing" : "pending" })) });
    const file = request.files.find((f) => commentSyntax(f.path));
    const content = file && addDemoComment(file.path, file.content, withoutContext(request.question), "edit");
    const change = file && content !== undefined
      ? { path: file.path, content }
      : { path: "patogramer-demo.md", content: `# ${DEMO_MARKER}\n\n${t("example proposal, no model was used")}\n` };
    const page = request.tools?.includes("read_page") ? /https?:\/\/[^\s<>")]+/.exec(withoutContext(request.question))?.[0].replace(/[.,;:]+$/, "") : undefined;
    const script: Array<Array<[string, Record<string, unknown>]>> = [
      [["update_plan", plan(0)], ["list_files", {}]],
      ...(page ? [[["read_page", { url: page, reason: t("The task links to it") }]] as Array<[string, Record<string, unknown>]>] : []),
      [["update_plan", plan(1)], ["write_file", change]],
      [["update_plan", plan(2)], ["run_command", { command: "git status --short", reason: t("To see what changed") }]],
      [["update_plan", plan(3)]],
    ];
    const calls = request.last ? undefined : script[done]?.map(([name, args], i) => ({ id: `demo-${done}-${i}`, name, arguments: args }));
    if (calls) {
      return { answer: "", tokens: 0, calls };
    }
    const answer = t("**Demo mode**: no model was used. I made a plan, wrote an example comment in `{0}` and ran a command, all in a separate copy of your project. With a real model, this is where it works until your task is done.", change.path);
    onText(answer);
    return { answer, tokens: 0 };
  }

  async summarize(request: SummaryRequest, signal?: AbortSignal): Promise<Summary> {
    await pause(this.delayMs, signal);
    return { text: `${t("**Demo mode**: no model was used.")} (${request.steps.length})`, tokens: 0 };
  }

  async propose(request: ProposeRequest, signal?: AbortSignal): Promise<Proposal> {
    await pause(this.delayMs, signal);
    const selected = request.selection && request.files.find((f) => f.path === request.selection?.path);
    const file = selected ?? request.files[0];
    if (!file) {
      throw new Error(t("Open a file first."));
    }
    const conflicted = request.files.filter((f) => conflictsIn(f.content).length);
    if (conflicted.length) {
      return {
        summary: t("**Demo mode**: no model was used. I kept both sides of each conflict, one after the other: a model would join them."),
        changes: conflicted.map((f) => ({ path: f.path, action: "modify", content: keepBoth(f.content), diff: "" })),
        tokens: 0,
      };
    }
    const content = addDemoComment(file.path, file.content, withoutContext(request.instruction), request.kind, selected ? request.selection?.start_line : undefined);
    if (content === undefined) {
      return { summary: t("Demo mode: {0} has no comment syntax (JSON), so there is nothing to propose. Try a code file.", file.path), changes: [], tokens: 0 };
    }
    return {
      summary: t("**Demo mode**: no model was used. I added a comment to `{0}`: it is the green line in the file. Keep it or discard it there, or from here.", file.path),
      changes: [{ path: file.path, action: "modify", content, diff: "" }],
      tokens: 0,
    };
  }

  async review(request: ReviewRequest, signal?: AbortSignal): Promise<Review> {
    await pause(this.delayMs, signal);
    const where = firstChangedLine(request.diff);
    return {
      summary: t("**Demo review**: always the same. No model read your changes."),
      findings: where ? [{ ...where, severity: "info", message: t("Example finding: click it to go to this line.") }] : [],
      tokens: 0,
    };
  }

  /** What the notes look like, with the names of the files and nothing else. */
  async writeGuide(request: GuideRequest, signal?: AbortSignal): Promise<GuidePart> {
    await pause(this.delayMs / 2, signal);
    const files = request.files.map((f) => `- \`${f.path}\``).join("\n");
    return { text: `${t("**Demo mode**: no model read these files. The real notes explain what each one does and how they work together.")}\n\n## Files\n\n${files}`, tokens: 0 };
  }

  /** A comment that says where it comes from, at the end of the line. */
  async complete({ path, before }: CompleteRequest, signal?: AbortSignal): Promise<Completion> {
    await pause(this.delayMs / 4, signal);
    const comment = commentSyntax(path);
    return { text: comment && before.trim() ? `${/\s$/.test(before) ? "" : " "}${comment.start} ${DEMO_MARKER}${comment.end ? ` ${comment.end}` : ""}` : "", tokens: 0 };
  }

  /** If the latest edit changed one word for another, the next line that still has the old one. */
  async nextEdit({ text, line, edits }: NextEditRequest, signal?: AbortSignal): Promise<NextEdit> {
    await pause(this.delayMs / 4, signal);
    const words = (code = ""): string[] => code.match(/[\p{L}\p{N}_]+/gu) ?? [];
    const last = edits.at(-1);
    const [before, after] = [words(last?.before), words(last?.after)];
    const changed = new Set(before.length === after.length ? before.flatMap((word, i) => (word === after[i] ? [] : [`${word}\n${after[i]}`])) : []);
    const lines = text.split("\n");
    if (changed.size === 1) {
      const [was, is] = [...changed][0].split("\n");
      const has = (code: string) => words(code).includes(was);
      const at = [...lines.keys()].find((i) => i >= line && has(lines[i])) ?? lines.findIndex(has);
      if (at >= 0) {
        return { line: at, old: [lines[at]], new: [lines[at].replace(/[\p{L}\p{N}_]+/gu, (word) => (word === was ? is : word))], tokens: 0 };
      }
    }
    return { line: 0, old: null, new: null, tokens: 0 };
  }

  async rate({ kind, good, before }: Rating): Promise<void> {
    const count = this.ratings.get(kind) ?? { good: 0, bad: 0 };
    count.good += Number(good === true) - Number(before === true);
    count.bad += Number(good === false) - Number(before === false);
    this.ratings.set(kind, count);
  }

  async setLimit(user: string | undefined, tokens: number | null): Promise<void> {
    if (tokens === null) {
      this.limits.delete(user ?? "");
    } else {
      this.limits.set(user ?? "", tokens);
    }
  }

  /** Invented people and numbers, to see what the page looks like. */
  async weekSummary(to: string): Promise<WeekSummary> {
    const { from, days, messages, tokens, kinds, ratings, users } = await this.usage(addDays(to, -6), to, true);
    const people = users!.length;
    return {
      from, to, messages, tokens, kinds, people, ratings: ratings!,
      before: { messages: Math.round(messages * 0.8), tokens: Math.round(tokens * 0.8), people: people - 1 },
      near: days.length ? [{ user: "luis@example.com", tokens: 2_000_000, used: 1_840_000 }] : [],
    };
  }

  async serverStatus(): Promise<ServerStatus> {
    const now = Date.now();
    const hours = Array.from({ length: 24 }, (_, i) => {
      const hour = new Date(now - (23 - i) * 3600_000);
      hour.setMinutes(0, 0, 0);
      const work = hour.getHours() >= 8 && hour.getHours() < 19;
      return { hour: hour.toISOString(), ok: work ? 20 + ((hour.getHours() * 7) % 25) : hour.getHours() % 3, failed: hour.getHours() === 11 ? 6 : 0 };
    });
    return {
      since: new Date(now - 3 * 24 * 3600_000).toISOString(), running: 2, waiting: 0, jobs: 0, hours,
      kinds: [{ kind: "agent", ok: 640, failed: 9, seconds: 14.2, waited: 0.4 }, { kind: "ask", ok: 310, failed: 3, seconds: 6.1, waited: 0.1 }, { kind: "edit", ok: 95, failed: 2, seconds: 21, waited: 0.2 }],
      models: [{ model: "demo", ok: 1045, failed: 14, seconds: 11.8, reserve: 3 }],
    };
  }

  async usage(from: string, to: string, everybody: boolean): Promise<UsageReport> {
    const days: string[] = [];
    for (let day = new Date(`${from}T00:00:00Z`); day <= new Date(`${to}T00:00:00Z`) && days.length < 800; day = new Date(day.getTime() + 24 * 3600_000)) {
      days.push(day.toISOString().slice(0, 10));
    }
    const people = [["ana@example.com", 9000, ["agent", "ask", "tests"]], ["luis@example.com", 5000, ["ask", "review", "edit"]], ["marta@example.com", 2000, ["fix", "ask", "commit"]]] as const;
    const users = people.map(([user, most, names], person) => {
      const each = days.map((day, i) => ({ day, tokens: ((i * 7 + person * 3) % 5) * most }));
      const tokens = each.reduce((sum, d) => sum + d.tokens, 0);
      const kinds = names.map((kind, i) => ({ kind, tokens: Math.round(tokens * [0.6, 0.3, 0.1][i]), messages: Math.round((tokens * [0.6, 0.3, 0.1][i]) / 4000) }));
      return { user, last: days.at(-1) ?? "", messages: kinds.reduce((sum, k) => sum + k.messages, 0), tokens, kinds, days: each };
    });
    if (!everybody) {
      const { messages, tokens, kinds, days: each } = users[0];
      return { from, to, messages, tokens, kinds, days: each, allowance: { tokens: this.limits.get("ana@example.com") ?? 2_000_000, used: tokens } };
    }
    const kinds = new Map<string, { kind: string; messages: number; tokens: number }>();
    for (const k of users.flatMap((u) => u.kinds)) {
      const sum = kinds.get(k.kind) ?? { kind: k.kind, messages: 0, tokens: 0 };
      kinds.set(k.kind, { kind: k.kind, messages: sum.messages + k.messages, tokens: sum.tokens + k.tokens });
    }
    return {
      from, to, users,
      ratings: [...this.ratings].map(([kind, count]) => ({ kind, ...count })).filter((r) => r.good || r.bad).sort((a, b) => b.bad - a.bad),
      limit: this.limits.get("") ?? null,
      limits: [...this.limits].filter(([user]) => user).map(([user, tokens]) => ({ user, tokens, used: users.find((u) => u.user === user)?.tokens ?? 0 })),
      kinds: [...kinds.values()].sort((a, b) => b.tokens - a.tokens),
      messages: users.reduce((sum, u) => sum + u.messages, 0), tokens: users.reduce((sum, u) => sum + u.tokens, 0),
      days: days.map((day, i) => ({ day, tokens: users.reduce((sum, u) => sum + u.days[i].tokens, 0) })),
    };
  }

  async team(): Promise<{ items: TeamItem[] }> {
    this.items ??= [
      demoItem("rule", "tests", t("Every change comes with its tests.")),
      demoItem("command", "new-endpoint", t("Add an endpoint for {input}, with its validation, its tests and its documentation, like those there are."), "agent"),
    ];
    return { items: [...this.items] };
  }

  async saveTeamItem(item: Pick<TeamItem, "kind" | "name" | "text" | "project" | "mode">, isNew: boolean): Promise<void> {
    const { items } = await this.team();
    const same = (i: TeamItem) => i.kind === item.kind && i.name === item.name;
    if (isNew && items.some(same)) {
      throw new Error(t("There is already one with that name: {0}.", item.name));
    }
    this.items = [...items.filter((i) => !same(i)), { ...demoItem(item.kind, item.name, item.text, item.mode), project: item.project }];
  }

  async deleteTeamItem(kind: string, name: string): Promise<void> {
    this.items = (await this.team()).items.filter((i) => i.kind !== kind || i.name !== name);
  }

  async createJob(request: JobRequest): Promise<JobSummary> {
    const id = `demo-${this.nextJob++}`;
    this.jobs.set(id, { id, prompt: request.prompt, created: Date.now(), cancelled: false });
    return { id, status: "queued" };
  }

  async listJobs(): Promise<{ jobs: JobSummary[] }> {
    const jobs = await Promise.all([...this.jobs.keys()].reverse().map((id) => this.getJob(id)));
    return { jobs };
  }

  async getJob(id: string): Promise<Job> {
    const job = this.jobs.get(id);
    if (!job) {
      throw new Error(t("There is no task {0}.", id));
    }
    const steps = [t("Planning the work"), t("Writing the code"), t("Writing the tests"), t("Running the tests"), t("Writing the documentation")];
    const elapsed = Date.now() - job.created;
    const reached = Math.min(steps.length, Math.floor(elapsed / this.stepMs) + 1);
    const progress = steps.slice(0, reached).map((step, i) => `${timestamp(new Date(job.created + i * this.stepMs))} ${step}`);
    const done = !job.cancelled && elapsed >= steps.length * this.stepMs;
    const status = job.cancelled ? "cancelled" : done ? "done" : "running";
    return {
      id,
      status,
      prompt: job.prompt,
      created: timestamp(new Date(job.created)),
      finished: done || job.cancelled ? timestamp(new Date()) : null,
      progress,
      error: null,
      result: done ? { status: "passed" } : undefined,
    };
  }

  async cancelJob(id: string): Promise<JobSummary> {
    const job = this.jobs.get(id);
    if (job) {
      job.cancelled = true;
    }
    return { id, status: "cancelling" };
  }

  async downloadArtifacts(id: string): Promise<Uint8Array> {
    const job = this.jobs.get(id);
    return zip([{
      name: "README.txt",
      content: t("Patogramer demo mode\n\nThis is an example result: no code was generated.\nTask: {0}\n", job?.prompt ?? id),
    }]);
  }
}

// Against a running DevFactory server (the demo mode is enough):
//   DEVFACTORY_TEST_SERVER=http://127.0.0.1:8766 DEVFACTORY_TEST_TOKEN=<api token> npm test
// If the server has a company sign-in whose page asks nothing (a stand-in), it signs in instead of using the token.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { CompanySignIn } from "../core/companySignIn";
import { ProposalConversation } from "../core/proposal";
import { ApiError, ServerClient } from "../core/serverClient";
import { runAgent } from "../core/agentLoop";
import { Tools, askWithTools } from "../core/toolLoop";

const server = process.env.DEVFACTORY_TEST_SERVER;
const token = process.env.DEVFACTORY_TEST_TOKEN;
const CS = "namespace Demo;\n\npublic static class Calc\n{\n    public static int Add(int a, int b) => a - b;\n}\n";

describe("against a DevFactory server", { skip: server ? false : "DEVFACTORY_TEST_SERVER is not set" }, () => {
  let signedIn: string | undefined;
  const client = new ServerClient(server ?? "http://127.0.0.1:1", async () => signedIn ?? token);

  before(async () => {
    const info = await client.info();
    if (info.sign_in) {
      const signIn = new CompanySignIn(info.sign_in);
      signedIn = (await signIn.signIn((url) => void fetch(url))).token;
    }
  });

  it("connects and knows who we are", async () => {
    const info = await client.info();
    assert.equal(info.name, "DevFactory");
    assert.ok(info.kinds.includes("tests"));
    const who = await client.whoami();
    assert.ok(["demo", "local", "palantir"].includes(who.mode));
    assert.match(who.user, info.sign_in ? /@/ : /^service$/);
  });

  it("says why an account is refused", async (test) => {
    const info = await client.info();
    if (!info.sign_in) {
      return test.skip("the server has no company sign-in");
    }
    const forged = new ServerClient(server!, async () => "not-a-token");
    await assert.rejects(forged.whoami(), (e: ApiError) => e.needsSignIn && /sign in again/.test(e.message));
  });

  it("answers a question about the selection", async () => {
    const response = await client.ask({
      question: "¿Qué hace Add?",
      files: [{ path: "src/Calc.cs", content: CS }],
      selection: { path: "src/Calc.cs", text: "a - b", start_line: 5, end_line: 5 },
    });
    assert.ok(response.answer.length > 0);
  });

  it("completes code, and says what else to change", async () => {
    const edits = [{ path: "src/Calc.cs", before: "F(price);", after: "F(cost);" }];
    const completion = await client.complete({ path: "src/Calc.cs", before: "int a", after: "", context: [{ path: "src/My shop.cs", text: "class Shop {}" }], edits });
    assert.equal(typeof completion.text, "string");
    const next = await client.nextEdit({ path: "src/Calc.cs", text: "F(cost);\nG(price);", line: 0, edits });
    assert.ok(next.old === null || next.old.length > 0);
  });

  it("lets the model look at the project before it answers", async () => {
    const seen: string[] = [];
    const tools: Tools = {
      names: ["search_code"], limit: 10_000, onCall: (call) => seen.push(call.name),
      run: async () => ({ text: "src/Calc.cs:5: Add" }),
    };
    const signal = new AbortController().signal;
    const { reply } = await askWithTools((use) => client.askStream({ question: "Where is Add?", files: [], ...use }, () => undefined, signal), tools, signal);
    assert.ok(reply.answer.length > 0);
    assert.deepEqual(seen, ["search_code"]);
  });

  it("lets the agent work with the tools of the editor", async () => {
    assert.ok((await client.info()).features?.includes("agent"));
    const seen: string[] = [];
    const signal = new AbortController().signal;
    const done = await runAgent({
      send: (use) => client.agentStream({ question: "Add a note", files: [], environment: "Windows", external: [], ...use }, () => undefined, signal),
      run: async (call) => {
        seen.push(call.name);
        return { text: "ok" };
      },
      verify: async () => undefined,
      names: ["list_files", "write_file", "update_plan"], limit: 60_000, maxRounds: 10, maxTokens: 1_000_000, signal, onTokens: () => undefined, onStep: async () => undefined,
    });
    assert.ok(done.text.length > 0 && !done.stopped);
    assert.ok(seen.includes("write_file"), seen.join());
  });

  it("proposes, refines and reviews the proposal", async () => {
    const conversation = new ProposalConversation("fix", [{ path: "src/Calc.cs", content: CS }], undefined);
    conversation.accept("Add must add", await client.propose(conversation.request("Add must add")));
    assert.equal(conversation.changes.length, 1);
    assert.equal(conversation.changes[0].action, "modify");
    assert.ok(conversation.changes[0].counts().added > 0);

    conversation.accept("and keep it short", await client.propose(conversation.request("and keep it short")));
    assert.equal(conversation.history.length, 2);
    assert.equal(conversation.changes.length, 1, "still measured against the original file");

    const diff = conversation.changes.map((c) => c.unifiedDiff()).join("");
    const step = { text: "Looking", calls: [{ id: "1", name: "list_files", arguments: {} }], results: [{ id: "1", text: "a.cs" }] };
    assert.ok((await client.summarize({ question: "Fix it", steps: [step] })).text);
    const review = await client.review({ diff, request: "Review this proposed change before it is applied.", files: [] });
    assert.ok(review.summary.length > 0);
  });

  it("writes the parts of the project guide and takes it with a question", async () => {
    const info = await client.info();
    assert.ok(info.features?.includes("project_guide") && info.guide_chars! > 0);
    const files = [{ path: "src/Calc.cs", content: CS }];
    const area = await client.writeGuide({ part: "area", name: "src", files });
    const overview = await client.writeGuide({ part: "overview", name: "demo", files: [{ path: "NOTES.md", content: area.text }] });
    assert.ok(overview.text.length > 0 && overview.tokens > 0);
    assert.ok((await client.ask({ question: "What is it?", files: [], guide: overview.text })).answer.length > 0);
  });

  it("shares rules and commands with the team", async () => {
    const name = `e2e-${Date.now()}`;
    const item = { kind: "command" as const, name, text: "Add {input}", project: "", mode: "agent" };
    await client.saveTeamItem(item, true);
    await assert.rejects(client.saveTeamItem(item, true), ApiError);
    await client.saveTeamItem({ ...item, text: "Add {input} with tests" }, false);
    const saved = (await client.team()).items.find((i) => i.name === name);
    assert.equal(saved?.text, "Add {input} with tests");
    assert.ok(saved?.editable && saved.updated);
    await client.deleteTeamItem("command", name);
    assert.ok(!(await client.team()).items.some((i) => i.name === name));
  });

  it("counts the tokens and what they were for", async () => {
    await client.ask({ question: "Commit", files: [], activity: "commit" });
    const today = new Date();
    const day = (offset: number) => new Date(today.getTime() + offset * 24 * 3600_000).toISOString().slice(0, 10);
    const report = await client.usage(day(-1), day(1), false);
    assert.ok(report.tokens > 0 && report.kinds.some((k) => k.kind === "commit"), JSON.stringify(report));
    assert.equal(report.users, undefined);
    const everybody = client.usage(day(-1), day(1), true);
    if ((await client.whoami()).manager) {
      assert.ok((await everybody).users!.length > 0);
      const week = await client.weekSummary(day(1)); // the server counts by its own date, not by that of UTC
      assert.ok(week.tokens > 0 && week.people > 0 && week.kinds.length > 0 && week.before.tokens >= 0, JSON.stringify(week));
    } else {
      await assert.rejects(everybody, /managers/);
    }
  });

  it("limits the tokens of a person", async () => {
    await client.setLimit("somebody@example.com", 1000);
    const { limits } = await client.usage("2026-01-01", "2026-01-02", true);
    assert.deepEqual(limits!.find((l) => l.user === "somebody@example.com"), { user: "somebody@example.com", tokens: 1000, used: 0 });
    await client.setLimit("somebody@example.com", null);
    assert.ok(!(await client.usage("2026-01-01", "2026-01-02", true)).limits!.some((l) => l.user === "somebody@example.com"));
  });

  it("completes the code at the cursor", async () => {
    const { text } = await client.complete({ path: "src/Calc.cs", before: CS.slice(0, 80), after: CS.slice(80) });
    assert.ok(text.length > 0);
  });

  it("runs a full task and downloads its result", async () => {
    const created = await client.createJob({ prompt: "A function that adds two numbers", languages: ["en"] });
    let job = await client.getJob(created.id);
    for (let i = 0; i < 120 && !["done", "error", "cancelled"].includes(job.status); i++) {
      await new Promise((r) => setTimeout(r, 500));
      job = await client.getJob(created.id);
    }
    assert.equal(job.status, "done", job.error ?? "");
    assert.ok(job.progress.length > 0);
    const zip = await client.downloadArtifacts(created.id);
    assert.deepEqual([...zip.subarray(0, 2)], [0x50, 0x4b], "a zip file");
    const { jobs } = await client.listJobs();
    assert.ok(jobs.some((j) => j.id === created.id));
  });
});
